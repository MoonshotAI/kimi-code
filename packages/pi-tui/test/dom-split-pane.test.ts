import assert from "node:assert";
import { describe, it } from "node:test";
import { rgbColor } from "../src/colors.ts";
import { ScrollView as LegacyScrollView } from "../src/components/scroll-view.ts";
import { DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, renderElementToAnsiLines, setTerminalColors, TuiDocument } from "../src/dom/document.ts";
import type { Box } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { DocumentPointer, type PointerInput } from "../src/dom/pointer.ts";
import { SplitPane } from "../src/dom/split-pane.ts";
import { TextBlock } from "../src/dom/text.ts";
import { stripTerminalSequences, visibleWidth } from "../src/utils.ts";
import { TestTui } from "./test-tui.ts";

const sgrPress = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}M`;
const sgrDrag = (x: number, y: number) => `\x1b[<32;${x + 1};${y + 1}M`;
const sgrMove = (x: number, y: number) => `\x1b[<35;${x + 1};${y + 1}M`;
const sgrRelease = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}m`;

function mounted(root: Box): DomComponent {
	return { [DOM_ELEMENT]: () => root, render: () => [], invalidate: () => {} };
}

function createHarness(columns = 31, rows = 4) {
	let cols = columns;
	let r = rows;
	const document = new TuiDocument({ requestRender: () => {} });
	const pointer = new DocumentPointer(document);
	let buffer = new CellBuffer(cols, r);
	const render = (nextCols = cols, nextRows = r): string[] => {
		cols = nextCols;
		r = nextRows;
		layoutDocument(document, cols, r);
		buffer = new CellBuffer(cols, r);
		paintDocument(document, buffer);
		return Array.from({ length: r }, (_, y) => buffer.rowText(y));
	};
	return { document, pointer, render, buffer: () => buffer };
}

function input(type: PointerInput["type"], x: number, y: number): PointerInput {
	return {
		type,
		x,
		y,
		button: type === "move" ? "none" : "left",
		shift: false,
		alt: false,
		ctrl: false,
	};
}

function osc22Writes(writes: readonly string[]): string[] {
	const matches: string[] = [];
	const pattern = /\x1b\]22;([^\x07]*)\x07/g;
	for (const chunk of writes) {
		for (const match of chunk.matchAll(pattern)) {
			matches.push(match[1]!);
		}
	}
	return matches;
}

async function withTerminalEnv<T>(
	overrides: Readonly<Record<string, string | undefined>>,
	run: () => Promise<T> | T,
): Promise<T> {
	const merged: Record<string, string | undefined> = {
		LC_TERMINAL: undefined,
		ITERM_SESSION_ID: undefined,
		...overrides,
	};
	const keys = ["TERM", "TERM_PROGRAM", "LC_TERMINAL", "ITERM_SESSION_ID", "TMUX", "STY", ...Object.keys(merged)];
	const saved = new Map<string, string | undefined>();
	for (const key of keys) saved.set(key, process.env[key]);
	try {
		for (const [key, value] of Object.entries(merged)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		return await run();
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

describe("SplitPane draggable split container", () => {
	it("splits available space 50/50 by default, supports trailing and leading tracking, and hides sash when one pane is hidden", () => {
		const { document, pointer, render } = createHarness(21, 3);
		const split = new SplitPane();
		Object.assign(split.style, { flexGrow: 1, flexBasis: 0 });
		split.leading.append(new TextBlock("LEFT"));
		split.trailing.append(new TextBlock("RIGHT"));
		document.root.append(split);

		// 21 cols - 1 sash = 20 -> 10 leading, 1 sash, 10 trailing
		let rows = render(21, 3);
		assert.strictEqual(split.leading.getBoundingClientRect().width, 10);
		assert.strictEqual(split.trailing.getBoundingClientRect().width, 10);
		assert.strictEqual(rows[0], "LEFT      │RIGHT     ");
		assert.strictEqual(rows[1], "          │          ");

		// Sash defaults to "ew-resize" in horizontal mode
		pointer.handle(input("move", 10, 0), false);
		assert.strictEqual(pointer.cursorStyle(), "ew-resize");

		// Tracking trailing at paneSize = 6 keeps trailing at 6 across window resizes
		split.paneSize = 6;
		render(21, 3);
		assert.deepStrictEqual(
			[split.leading.getBoundingClientRect().width, split.trailing.getBoundingClientRect().width],
			[14, 6],
		);
		render(31, 3);
		assert.deepStrictEqual(
			[split.leading.getBoundingClientRect().width, split.trailing.getBoundingClientRect().width],
			[24, 6],
		);

		// Tracking leading at paneSize = 8 keeps leading at 8 across window resizes
		split.sizedPane = "leading";
		split.paneSize = 8;
		render(31, 3);
		assert.deepStrictEqual(
			[split.leading.getBoundingClientRect().width, split.trailing.getBoundingClientRect().width],
			[8, 22],
		);

		// Hiding trailing hides sash and expands leading to 100% (ignoring leading maxWidth limit if any)
		split.leading.style.maxWidth = 12;
		split.trailing.hidden = true;
		rows = render(21, 2);
		assert.strictEqual(split.leading.getBoundingClientRect().width, 21);
		assert.strictEqual(rows[0], "LEFT                 ");

		// Hiding leading while showing trailing expands trailing to 100%
		split.trailing.hidden = false;
		split.leading.hidden = true;
		rows = render(21, 2);
		assert.strictEqual(split.trailing.getBoundingClientRect().width, 21);
		assert.strictEqual(rows[0], "RIGHT                ");
	});

	it("clamps against min/max bounds on both panes and degrades gracefully without overflow or negative sizes in narrow terminals", () => {
		const { document, render } = createHarness(31, 2);
		const split = new SplitPane();
		Object.assign(split.style, { flexGrow: 1, flexBasis: 0 });
		Object.assign(split.leading.style, { minWidth: 12 });
		Object.assign(split.trailing.style, { minWidth: 6, maxWidth: 14 });
		split.paneSize = 25;
		document.root.append(split);

		// Available = 30 -> trailing clamped to maxWidth 14, leading gets 16 (>= 12)
		render(31, 2);
		assert.deepStrictEqual(
			[split.leading.getBoundingClientRect().width, split.trailing.getBoundingClientRect().width],
			[16, 14],
		);

		// Shrinking window to 23 (available = 22): leading minWidth=12 forces trailing down to 10
		render(23, 2);
		assert.deepStrictEqual(
			[split.leading.getBoundingClientRect().width, split.trailing.getBoundingClientRect().width],
			[12, 10],
		);

		// Narrow terminal smaller than minSum + 1 (e.g. 13 cols -> available = 12 < 12 + 6 = 18): proportional non-negative fit!
		render(13, 2);
		const leadW = split.leading.getBoundingClientRect().width;
		const trailW = split.trailing.getBoundingClientRect().width;
		assert.ok(leadW >= 0 && trailW >= 0);
		assert.strictEqual(leadW + 1 + trailW, 13);

		// Extreme 1-col and 0-col widths never produce negative rects
		render(1, 2);
		assert.strictEqual(
			split.leading.getBoundingClientRect().width + split.trailing.getBoundingClientRect().width,
			0,
		);
	});

	it("supports vertical column splitting with ─ sash, ns-resize cursor, and drag resizing", () => {
		const { document, pointer, render } = createHarness(10, 9);
		const split = new SplitPane();
		Object.assign(split.style, { flexDirection: "column", flexGrow: 1, flexBasis: 0 });
		split.sizedPane = "leading";
		split.paneSize = 3;
		split.defaultPaneSize = 2;
		Object.assign(split.leading.style, { minHeight: 2, maxHeight: 6 });
		Object.assign(split.trailing.style, { minHeight: 2 });
		split.leading.append(new TextBlock("TOP"));
		split.trailing.append(new TextBlock("BOTTOM"));
		document.root.append(split);

		const rows = render(10, 9);
		assert.strictEqual(split.leading.getBoundingClientRect().height, 3);
		assert.strictEqual(split.trailing.getBoundingClientRect().height, 5);
		assert.strictEqual(rows[3], "──────────");

		pointer.handle(input("move", 4, 3), false);
		assert.strictEqual(pointer.cursorStyle(), "ns-resize");

		// Drag sash downward from y=3 to y=5 -> leading grows from 3 to 5
		pointer.handle(input("press", 4, 3), false);
		pointer.handle(input("drag", 4, 5), false);
		pointer.handle(input("release", 4, 5), false);
		render(10, 9);
		assert.strictEqual(split.paneSize, 5);
		assert.strictEqual(split.leading.getBoundingClientRect().height, 5);
		assert.strictEqual(split.trailing.getBoundingClientRect().height, 3);

		// Jittery double-click on vertical sash (y=5 -> 4 -> release, then y=4 -> release) resets to defaultPaneSize = 2
		pointer.handle(input("press", 4, 5), false);
		pointer.handle(input("drag", 4, 4), false);
		pointer.handle(input("release", 4, 4), false);
		render(10, 9);
		assert.strictEqual(split.paneSize, 4);
		pointer.handle(input("press", 4, 4), false);
		pointer.handle(input("release", 4, 4), false);
		render(10, 9);
		assert.strictEqual(split.paneSize, 2);
	});

	it("commits drag on pointerup, resets to defaultPaneSize on jittery double-click, and paints idle/hover/drag sash feedback", () => {
		const { document, pointer, render, buffer } = createHarness(31, 3);
		const split = new SplitPane();
		Object.assign(split.style, { flexGrow: 1, flexBasis: 0, borderColor: rgbColor(90, 100, 110) });
		split.paneSize = 10;
		split.defaultPaneSize = 12;
		Object.assign(split.leading.style, { minWidth: 8 });
		Object.assign(split.trailing.style, { minWidth: 6, maxWidth: 18 });
		document.root.append(split);

		// Initial: width=31, trailing=10 -> leading=20, sash at x=20
		setTerminalColors(document, { background: { r: 30, g: 30, b: 30 } });
		render(31, 3);
		const idleFg = buffer().fg[20]!;
		const idleAttrs = buffer().attrs[20]!;
		assert.strictEqual(idleAttrs, 0);

		// Hover sash at x=20 -> bold visual feedback
		pointer.handle(input("move", 20, 1), false);
		render(31, 3);
		const hoverAttrs = buffer().attrs[20]!;
		assert.notStrictEqual(hoverAttrs, idleAttrs);

		// Press and drag sash left to x=15 -> trailing becomes 15, dragging state shows highlight bg + bold in both dark and light themes
		pointer.handle(input("press", 20, 1), false);
		pointer.handle(input("drag", 15, 1), false);
		render(31, 3);
		assert.strictEqual(split.paneSize, 15);
		const darkDragBg = buffer().bg[15]!;
		assert.notStrictEqual(darkDragBg, 0);
		assert.notStrictEqual(buffer().fg[15]!, idleFg);
		setTerminalColors(document, { background: { r: 255, g: 255, b: 255 } });
		render(31, 3);
		const lightDragBg = buffer().bg[15]!;
		assert.notStrictEqual(lightDragBg, 0);
		assert.notStrictEqual(lightDragBg, darkDragBg);
		pointer.handle(input("release", 15, 1), false);
		render(31, 3);
		assert.strictEqual(split.paneSize, 15);

		// A quick 1-cell nudge right after a 5-cell drag does NOT falsely trigger double-click reset (15 -> 14),
		// and a second click right after that 1-cell jittery click completes the double-click reset to defaultPaneSize (12)!
		pointer.handle(input("press", 15, 1), false);
		pointer.handle(input("drag", 16, 1), false);
		pointer.handle(input("release", 16, 1), false);
		render(31, 3);
		assert.strictEqual(split.paneSize, 14);

		pointer.handle(input("press", 16, 1), false);
		pointer.handle(input("release", 16, 1), false);
		render(31, 3);
		assert.strictEqual(split.paneSize, 12);
		assert.strictEqual(split.trailing.getBoundingClientRect().width, 12);
	});

	it("rolls back paneSize when cancelled mid-drag by Escape, terminal FOCUS_OUT (\\x1b[O, resetting OSC 22), or unmount", async () => {
		await withTerminalEnv(
			{ TERM: "xterm-256color", TERM_PROGRAM: "ghostty", TMUX: undefined, STY: undefined },
			async () => {
				const tui = new TestTui(31, 4);
				const split = new SplitPane();
				Object.assign(split.style, { height: 4 });
				split.paneSize = 10;
				split.leading.append(new TextBlock("main"));
				split.trailing.append(new TextBlock("btw"));
				tui.host.setLayoutRoot(new LegacyScrollView(mounted(split), { primary: true, scrollbar: "hidden" }));

				try {
					await tui.start();
					await tui.draw();
					// Sash is at x = 31 - 1 - 10 = 20
					assert.strictEqual(split.trailing.getBoundingClientRect().width, 10);

					// 1. Mid-drag Escape rolls paneSize back from 16 to 10!
					tui.terminal.sendInput(sgrMove(20, 1));
					assert.deepStrictEqual(osc22Writes(tui.writes), ["ew-resize"]);
					tui.terminal.sendInput(sgrPress(20, 1));
					tui.terminal.sendInput(sgrDrag(14, 1));
					await tui.draw();
					assert.strictEqual(split.paneSize, 16);

					tui.terminal.sendInput("\x1b");
					await tui.draw();
					assert.strictEqual(split.paneSize, 10);
					assert.strictEqual(split.trailing.getBoundingClientRect().width, 10);
					// Pointer was at x=14 (now over leading pane, cursor="default") -> OSC 22 resets to ""
					assert.deepStrictEqual(osc22Writes(tui.writes), ["ew-resize", ""]);
					tui.terminal.sendInput(sgrRelease(14, 1));

					// 2. Mid-drag FOCUS_OUT (\x1b[O) from undefined (50/50) rolls paneSize back to undefined AND resets OSC 22!
					split.paneSize = undefined;
					await tui.draw();
					// 31 - 1 = 30 -> 15 / 1 / 15 -> sash at x = 15
					assert.strictEqual(split.trailing.getBoundingClientRect().width, 15);
					tui.terminal.sendInput(sgrMove(15, 1));
					assert.strictEqual(osc22Writes(tui.writes).at(-1), "ew-resize");
					tui.terminal.sendInput(sgrPress(15, 1));
					tui.terminal.sendInput(sgrDrag(10, 1));
					await tui.draw();
					assert.strictEqual(split.paneSize, 20);

					tui.terminal.sendInput("\x1b[O");
					await tui.draw();
					assert.strictEqual(split.paneSize, undefined);
					assert.strictEqual(split.trailing.getBoundingClientRect().width, 15);
					assert.strictEqual(osc22Writes(tui.writes).at(-1), "");

					// 3. Unmounting mid-drag also rolls back paneSize cleanly
					tui.terminal.sendInput(sgrMove(15, 1));
					tui.terminal.sendInput(sgrPress(15, 1));
					tui.terminal.sendInput(sgrDrag(12, 1));
					assert.strictEqual(split.paneSize, 18);
					split.remove();
					assert.strictEqual(split.paneSize, undefined);
				} finally {
					tui.stop();
				}
			},
		);
	});

	it("safely blanks half-cut double-width CJK graphemes at the split boundary without shifting the │ sash or trailing columns", async () => {
		const tui = new TestTui(16, 3);
		const split = new SplitPane();
		Object.assign(split.style, { height: 3 });
		split.sizedPane = "leading";
		// Set leading width to an odd column count (5) while leading contains nowrap double-width CJK ("你好世界" = 8 cols):
		// Cols 0..1 = "你", Cols 2..3 = "好", Col 4 cuts "世" in half -> must blank col 4 to " ", keep "│" strictly at col 5!
		split.paneSize = 5;
		const leftText = new TextBlock("你好世界\n一二三四");
		leftText.style.textWrap = "nowrap";
		const rightText = new TextBlock("右侧栏\n第二行");
		rightText.style.textWrap = "nowrap";
		split.leading.append(leftText);
		split.trailing.append(rightText);
		tui.host.setLayoutRoot(new LegacyScrollView(mounted(split), { primary: true, scrollbar: "hidden" }));

		try {
			await tui.start();
			const screen = await tui.draw();
			assert.strictEqual(screen[0], "你好 │右侧栏");
			assert.strictEqual(screen[1], "一二 │第二行");
			assert.strictEqual(tui.cell(4, 0).chars, " ");
			assert.strictEqual(tui.cell(5, 0).chars, "│");
			assert.strictEqual(tui.cell(6, 0).chars, "右");

			// Dragging sash 1 col right to paneSize = 6 now fits "世" cleanly at cols 4..5 and puts "│" at col 6!
			tui.terminal.sendInput(sgrPress(5, 0));
			tui.terminal.sendInput(sgrDrag(6, 0));
			tui.terminal.sendInput(sgrRelease(6, 0));
			const resized = await tui.draw();
			assert.strictEqual(resized[0], "你好世│右侧栏");
			assert.strictEqual(resized[1], "一二三│第二行");
			assert.strictEqual(tui.cell(6, 0).chars, "│");
			assert.strictEqual(tui.cell(7, 0).chars, "右");

			// Standalone renderElementToAnsiLines also preserves exact visible widths and CJK boundary alignment
			const ansiLines = renderElementToAnsiLines(split, 16);
			assert.strictEqual(stripTerminalSequences(ansiLines[0]!), "你好世│右侧栏");
			assert.ok(visibleWidth(ansiLines[0]!) <= 16);
		} finally {
			tui.stop();
		}
	});
});
