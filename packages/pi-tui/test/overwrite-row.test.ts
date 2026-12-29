import assert from "node:assert";
import { describe, it } from "node:test";
import { ScrollView } from "../src/components/scroll-view.ts";
import type { Terminal } from "../src/terminal.ts";
import type { Component, TuiBase } from "../src/tui.ts";
import { TuiAltScreen } from "../src/tui-alt-screen.ts";
import { TuiDomScreen } from "../src/tui-dom-screen.ts";
import { TuiMainScreen } from "../src/tui-main-screen.ts";
import { visibleWidth } from "../src/utils.ts";
import { RecordingTerminal } from "./test-tui.ts";

const COLUMNS = 24;
const ROWS = 6;
const SCROLL_STEPS = [1, 2, 5, -1, -4, 6, 1, -2, 3, -6];
const ERASE_ROW = "\x1b[2K";

type Screen = { readonly tui: TuiBase; readonly scrollBy: (rows: number) => void };

const staticLines = (render: (width: number) => string[]): Component => ({ render, invalidate: () => {} });

function scrollViewOn(tui: TuiAltScreen | TuiDomScreen, lines: readonly string[]): Screen {
	const scrollView = new ScrollView(
		staticLines(() => [...lines]),
		{ primary: true, scrollbar: "always" },
	);
	tui.setLayoutRoot(scrollView);
	return { tui, scrollBy: (rows) => scrollView.scrollBy(rows) };
}

const SCREENS: Readonly<Record<string, (terminal: Terminal, lines: readonly string[]) => Screen>> = {
	TuiAltScreen: (terminal, lines) => scrollViewOn(new TuiAltScreen(terminal), lines),
	TuiDomScreen: (terminal, lines) => scrollViewOn(new TuiDomScreen(terminal), lines),
	TuiMainScreen: (terminal, lines) => {
		const tui = new TuiMainScreen(terminal);
		let top = 0;
		tui.addChild(
			staticLines((width) =>
				lines
					.slice(top, top + ROWS)
					.map((line, row) => `${line}${" ".repeat(width - 1 - visibleWidth(line))}${row === top % ROWS ? "┃" : "│"}`),
			),
		);
		return {
			tui,
			scrollBy: (rows) => {
				top = Math.max(0, Math.min(lines.length - ROWS, top + rows));
			},
		};
	},
};

/** Scrolls through the lines, and returns what each frame wrote and what each of its rows then shows. */
async function scrollThrough(
	create: (terminal: Terminal, lines: readonly string[]) => Screen,
	lines: readonly string[],
): Promise<{ readonly written: string; readonly rows: readonly string[] }[]> {
	const terminal = new RecordingTerminal(COLUMNS, ROWS, { terminalAppWidths: true });
	const { tui, scrollBy } = create(terminal, lines);
	tui.start();
	await terminal.waitForRender();
	const frames = [];
	for (const rows of SCROLL_STEPS) {
		const before = terminal.writes.length;
		scrollBy(rows);
		tui.renderNow();
		await terminal.flush();
		frames.push({ written: terminal.writes.slice(before).join(""), rows: terminal.getViewport() });
	}
	tui.stop();
	return frames;
}

describe("rows written over older ones", () => {
	for (const [name, create] of Object.entries(SCREENS)) {
		it(`shows one scrollbar on every row while rows with ⚠️ scroll in ${name}`, async () => {
			const symbols = ["plain", "⚠️ warning", "✅ passed", "✔️ done ▶️ next", "中文", "ℹ️ 说明"];
			const lines = Array.from({ length: 30 }, (_, index) => `${symbols[index % symbols.length]} ${index}`);
			const frames = await scrollThrough(create, lines);
			for (const [frame, { rows }] of frames.entries()) {
				assert.deepStrictEqual(
					rows.map((row) => row.match(/[│┃]/g)?.length),
					rows.map(() => 1),
					`frame ${frame}:\n${rows.join("\n")}`,
				);
			}
		});

		it(`erases no row first when all symbols have the same width everywhere in ${name}`, async () => {
			const symbols = ["plain", "✅ passed", "😀 smile", "中文，标点", "• item"];
			const lines = Array.from({ length: 30 }, (_, index) => `${symbols[index % symbols.length]} ${index}`);
			const frames = await scrollThrough(create, lines);
			assert.ok(frames.every(({ written }) => written !== "" && !written.includes(ERASE_ROW)));
		});
	}
});
