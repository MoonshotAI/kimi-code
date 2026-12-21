import assert from "node:assert";
import { describe, it } from "node:test";
import { ScrollView as LegacyScrollView } from "../src/components/scroll-view.ts";
import { DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { Box, type CursorStyle, ScrollView } from "../src/dom/element.ts";
import { Popover } from "../src/dom/popover.ts";
import { Span, TextBlock } from "../src/dom/text.ts";
import { Input, TextArea } from "../src/dom/text-control.ts";
import { supportsPointerCursorShape } from "../src/terminal-image.ts";
import { TestTui } from "./test-tui.ts";

const sgrPress = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}M`;
const sgrDrag = (x: number, y: number) => `\x1b[<32;${x + 1};${y + 1}M`;
const sgrMove = (x: number, y: number) => `\x1b[<35;${x + 1};${y + 1}M`;
const sgrRelease = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}m`;

function mounted(root: Box): DomComponent {
	return { [DOM_ELEMENT]: () => root, render: () => [], invalidate: () => {} };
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
	for (const key of keys) {
		saved.set(key, process.env[key]);
	}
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

describe("style.cursor resolution and OSC 22 terminal pointer protocol", () => {
	it("gates OSC 22 support across modern terminals, Apple_Terminal, iTerm2, dumb terminals, and multiplexers", () => {
		assert.strictEqual(supportsPointerCursorShape({ TERM: "xterm-256color", TERM_PROGRAM: "ghostty" }), true);
		assert.strictEqual(supportsPointerCursorShape({ TERM: "xterm-kitty" }), true);
		assert.strictEqual(supportsPointerCursorShape({ TERM: "xterm-256color", TERM_PROGRAM: "WezTerm" }), true);
		assert.strictEqual(supportsPointerCursorShape({ TERM: "foot" }), true);
		assert.strictEqual(supportsPointerCursorShape({ TERM: "alacritty" }), true);
		assert.strictEqual(supportsPointerCursorShape({ TERM: "xterm-256color", TERM_PROGRAM: "vscode" }), true);

		assert.strictEqual(supportsPointerCursorShape({ TERM: "dumb", TERM_PROGRAM: "ghostty" }), false);
		assert.strictEqual(supportsPointerCursorShape({ TERM: "xterm-256color", TERM_PROGRAM: "Apple_Terminal" }), false);
		assert.strictEqual(supportsPointerCursorShape({ TERM: "xterm-256color", TERM_PROGRAM: "iTerm.app" }), false);
		assert.strictEqual(supportsPointerCursorShape({ TERM: "xterm-256color", LC_TERMINAL: "iTerm2" }), false);
		assert.strictEqual(supportsPointerCursorShape({ TERM: "xterm-256color", ITERM_SESSION_ID: "w0t0p0:1234" }), false);
		assert.strictEqual(
			supportsPointerCursorShape({ TERM: "xterm-256color", TERM_PROGRAM: "ghostty", TMUX: "/tmp/tmux-501/default,1,0" }),
			false,
		);
		assert.strictEqual(supportsPointerCursorShape({ TERM: "tmux-256color" }), false);
		assert.strictEqual(supportsPointerCursorShape({ TERM: "screen-256color" }), false);
		assert.strictEqual(supportsPointerCursorShape({ TERM: "xterm-256color", STY: "1234.pts-0" }), false);
	});

	it("emits nothing when gated off by Apple_Terminal, iTerm2, dumb TERM, or TMUX", async () => {
		for (const env of [
			{ TERM: "dumb", TERM_PROGRAM: "ghostty", LC_TERMINAL: undefined, TMUX: undefined, STY: undefined },
			{ TERM: "xterm-256color", TERM_PROGRAM: "Apple_Terminal", LC_TERMINAL: undefined, TMUX: undefined, STY: undefined },
			{ TERM: "xterm-256color", TERM_PROGRAM: "iTerm.app", LC_TERMINAL: undefined, TMUX: undefined, STY: undefined },
			{ TERM: "xterm-256color", TERM_PROGRAM: undefined, LC_TERMINAL: "iTerm2", TMUX: undefined, STY: undefined },
			{ TERM: "xterm-256color", TERM_PROGRAM: undefined, ITERM_SESSION_ID: "w0t0p0:1234", TMUX: undefined, STY: undefined },
			{
				TERM: "xterm-256color",
				TERM_PROGRAM: "ghostty",
				LC_TERMINAL: undefined,
				TMUX: "/tmp/tmux-501/default,1,0",
				STY: undefined,
			},
		]) {
			await withTerminalEnv(env, async () => {
				const tui = new TestTui(20, 4);
				const root = new Box();
				const button = new Box();
				Object.assign(button.style, { width: 8, height: 2, cursor: "pointer" });
				root.append(button);
				tui.host.setLayoutRoot(new LegacyScrollView(mounted(root), { primary: true, scrollbar: "hidden" }));
				try {
					await tui.start();
					tui.terminal.sendInput(sgrMove(2, 0));
					await tui.draw();
					assert.deepStrictEqual(osc22Writes(tui.writes), []);
				} finally {
					tui.stop();
				}
			});
		}
	});

	it("resolves explicit style.cursor, ancestor inheritance, Span.href default 'pointer', Input/TextArea default 'text', and scrollbar 'default' with deduplication", async () => {
		await withTerminalEnv(
			{ TERM: "xterm-256color", TERM_PROGRAM: "ghostty", LC_TERMINAL: undefined, TMUX: undefined, STY: undefined },
			async () => {
				const tui = new TestTui(30, 8);
				const root = new Box();

				const card = new Box();
				card.style.cursor = "grab";
				const paragraph = new TextBlock();
				const link = new Span("link");
				link.href = "https://example.com";
				const overriddenLink = new Span("plain");
				overriddenLink.href = "https://example.com/2";
				overriddenLink.style.cursor = "not-allowed";
				paragraph.append("drag ", link, " ", overriddenLink);
				card.append(paragraph);

				const input = new Input();
				input.value = "edit";

				const area = new TextArea();
				Object.assign(area.style, { width: 10, height: 2 });
				area.value = "line 1\nline 2\nline 3\nline 4";

				const plain = new TextBlock("plain footer");

				root.append(card, input, area, plain);
				tui.host.setLayoutRoot(new LegacyScrollView(mounted(root), { primary: true, scrollbar: "hidden" }));

				try {
					await tui.start();
					await tui.draw();
					assert.deepStrictEqual(osc22Writes(tui.writes), []);

					// Row 0: "drag link plain" inside card(cursor="grab")
					// col 1 is "drag" -> inherits "grab" from card
					tui.terminal.sendInput(sgrMove(1, 0));
					// Moving within the same cursor region emits no duplicate OSC 22
					tui.terminal.sendInput(sgrMove(2, 0));
					assert.deepStrictEqual(osc22Writes(tui.writes), ["grab"]);

					// col 6 is "link" (Span with href, no explicit cursor) -> semantic default "pointer" beats ancestor "grab"
					tui.terminal.sendInput(sgrMove(6, 0));
					assert.deepStrictEqual(osc22Writes(tui.writes), ["grab", "pointer"]);

					// col 11 is "plain" (Span with href AND explicit cursor="not-allowed") -> explicit wins
					tui.terminal.sendInput(sgrMove(11, 0));
					assert.deepStrictEqual(osc22Writes(tui.writes), ["grab", "pointer", "not-allowed"]);

					// Row 1: Input -> semantic default "text"
					const inputRect = input.getBoundingClientRect();
					tui.terminal.sendInput(sgrMove(inputRect.x + 1, inputRect.y));
					assert.deepStrictEqual(osc22Writes(tui.writes), ["grab", "pointer", "not-allowed", "text"]);

					// TextArea content cell -> "text", but its vertical scrollbar column -> "default"
					const areaRect = area.getBoundingClientRect();
					tui.terminal.sendInput(sgrMove(areaRect.x + 1, areaRect.y));
					assert.deepStrictEqual(osc22Writes(tui.writes), ["grab", "pointer", "not-allowed", "text"]);
					tui.terminal.sendInput(sgrMove(areaRect.x + areaRect.width - 1, areaRect.y));
					assert.deepStrictEqual(osc22Writes(tui.writes), ["grab", "pointer", "not-allowed", "text", ""]);

					// Updating style.cursor dynamically updates OSC 22 on repaint without relayout
					const plainRect = plain.getBoundingClientRect();
					tui.terminal.sendInput(sgrMove(plainRect.x + 1, plainRect.y));
					const nextCursor: CursorStyle = "ew-resize";
					plain.style.cursor = nextCursor;
					await tui.draw();
					assert.deepStrictEqual(osc22Writes(tui.writes), ["grab", "pointer", "not-allowed", "text", "", "ew-resize"]);

					// ScrollView scrollbar also resolves to "default"
					const scroll = new ScrollView();
					Object.assign(scroll.style, { width: 8, height: 2, cursor: "pointer" });
					scroll.append(new TextBlock("a\nb\nc\nd"));
					const pop = new Popover();
					pop.append(scroll);
					tui.document.root.append(pop);
					pop.show();
					await tui.draw();
					const scrollRect = scroll.getBoundingClientRect();
					tui.terminal.sendInput(sgrMove(scrollRect.x + 1, scrollRect.y));
					assert.strictEqual(osc22Writes(tui.writes).at(-1), "pointer");
					tui.terminal.sendInput(sgrMove(scrollRect.x + scrollRect.width - 1, scrollRect.y));
					assert.strictEqual(osc22Writes(tui.writes).at(-1), "");
				} finally {
					tui.stop();
				}
			},
		);
	});

	it("locks cursor shape to the captured element during drag and reconciles after release or Escape", async () => {
		await withTerminalEnv(
			{ TERM: "xterm-256color", TERM_PROGRAM: "ghostty", LC_TERMINAL: undefined, TMUX: undefined, STY: undefined },
			async () => {
				const tui = new TestTui(24, 4);
				const root = new Box();
				root.style.flexDirection = "row";
				const sash = new Box();
				Object.assign(sash.style, { width: 1, height: 4, cursor: "ew-resize" });
				const editor = new Input();
				Object.assign(editor.style, { flexGrow: 1 });
				root.append(sash, editor);
				tui.host.setLayoutRoot(new LegacyScrollView(mounted(root), { primary: true, scrollbar: "hidden" }));

				sash.addEventListener("pointerdown", (event) => {
					event.preventDefault();
					sash.setPointerCapture();
				});

				try {
					await tui.start();
					await tui.draw();

					tui.terminal.sendInput(sgrMove(0, 0));
					assert.deepStrictEqual(osc22Writes(tui.writes), ["ew-resize"]);

					// Dragging over Input keeps cursor at "ew-resize" while sash holds pointer capture!
					tui.terminal.sendInput(sgrPress(0, 0));
					tui.terminal.sendInput(sgrDrag(5, 0));
					assert.deepStrictEqual(osc22Writes(tui.writes), ["ew-resize"]);

					// Releasing over Input immediately switches OSC 22 to Input's "text" cursor!
					tui.terminal.sendInput(sgrRelease(5, 0));
					assert.deepStrictEqual(osc22Writes(tui.writes), ["ew-resize", "text"]);

					// Press again on sash, drag over Input, and cancel via Escape -> immediately switches to "text"!
					tui.terminal.sendInput(sgrMove(0, 0));
					assert.deepStrictEqual(osc22Writes(tui.writes), ["ew-resize", "text", "ew-resize"]);
					tui.terminal.sendInput(sgrPress(0, 0));
					tui.terminal.sendInput(sgrDrag(5, 0));
					tui.terminal.sendInput("\x1b");
					assert.deepStrictEqual(osc22Writes(tui.writes), ["ew-resize", "text", "ew-resize", "text"]);
				} finally {
					tui.stop();
				}
			},
		);
	});

	it("resets OSC 22 to default on FOCUS_OUT (\\x1b[O), Dialog backdrop, stop(), and exit restore prefix", async () => {
		await withTerminalEnv(
			{ TERM: "xterm-256color", TERM_PROGRAM: "ghostty", LC_TERMINAL: undefined, TMUX: undefined, STY: undefined },
			async () => {
				const tui = new TestTui(24, 6);
				const root = new Box();
				const button = new Box();
				Object.assign(button.style, { width: 10, height: 2, cursor: "grabbing" });
				root.append(button);
				tui.host.setLayoutRoot(new LegacyScrollView(mounted(root), { primary: true, scrollbar: "hidden" }));

				await tui.start();
				await tui.draw();

				// 1. FOCUS_OUT resets active cursor
				tui.terminal.sendInput(sgrMove(1, 0));
				assert.deepStrictEqual(osc22Writes(tui.writes), ["grabbing"]);
				tui.terminal.sendInput("\x1b[O");
				assert.deepStrictEqual(osc22Writes(tui.writes), ["grabbing", ""]);

				// 2. Modal dialog backdrop resolves to default even when dialog itself sets cursor
				const dialog = new Dialog();
				Object.assign(dialog.style, { width: 8, height: 2, cursor: "pointer" });
				dialog.append(new TextBlock("modal"));
				tui.document.root.append(dialog);
				dialog.showModal();
				await tui.draw();
				const dialogRect = dialog.getBoundingClientRect();
				tui.terminal.sendInput(sgrMove(dialogRect.x + 1, dialogRect.y));
				assert.deepStrictEqual(osc22Writes(tui.writes), ["grabbing", "", "pointer"]);
				tui.terminal.sendInput(sgrMove(0, 0));
				assert.deepStrictEqual(osc22Writes(tui.writes), ["grabbing", "", "pointer", ""]);
				dialog.close();
				await tui.draw();

				// 3. Emergency exit restore prefix includes \x1b]22;\x07 when non-default cursor was sent without corrupting live cursor state
				tui.terminal.sendInput(sgrMove(1, 0));
				assert.strictEqual(osc22Writes(tui.writes).at(-1), "grabbing");
				let exitPrefix = "";
				const getPrefix = (tui.host as unknown as { getExitRestorePrefix(): string }).getExitRestorePrefix.bind(
					tui.host,
				);
				exitPrefix = getPrefix();
				assert.ok(exitPrefix.includes("\x1b]22;\x07"));
				tui.terminal.sendInput(sgrMove(1, 4));
				assert.strictEqual(osc22Writes(tui.writes).at(-1), "");

				// 4. Normal stop() resets an active non-default cursor before leaving the terminal
				tui.terminal.sendInput(sgrMove(2, 0));
				assert.strictEqual(osc22Writes(tui.writes).at(-1), "grabbing");
				const beforeStopCount = osc22Writes(tui.writes).length;
				tui.stop();
				assert.deepStrictEqual(osc22Writes(tui.writes).slice(beforeStopCount), [""]);
			},
		);
	});

	it("emits 'pointer' over SearchBoxElement navigation buttons and 'text' over its query input", async () => {
		await withTerminalEnv(
			{ TERM: "xterm-256color", TERM_PROGRAM: "ghostty", LC_TERMINAL: undefined, TMUX: undefined, STY: undefined },
			async () => {
				const tui = new TestTui(80, 10);
				const root = new Box();
				root.append(new TextBlock("needle one\nneedle two\nneedle three"));
				tui.host.setLayoutRoot(new LegacyScrollView(mounted(root), { primary: true, scrollbar: "hidden" }));

				try {
					await tui.start();
					tui.host.openSearch("needle");
					await tui.draw();

					const rows = tui.screen();
					const prevCol = rows[3]!.indexOf("↑");
					const sepCol = rows[3]!.indexOf("·");
					const nextCol = rows[3]!.indexOf("↓");
					const inputCol = rows[2]!.lastIndexOf("needle");
					assert.ok(prevCol >= 0 && sepCol > prevCol && nextCol > sepCol && inputCol >= 0);

					tui.terminal.sendInput(sgrMove(prevCol, 3));
					assert.deepStrictEqual(osc22Writes(tui.writes), ["pointer"]);

					tui.terminal.sendInput(sgrMove(sepCol, 3));
					assert.deepStrictEqual(osc22Writes(tui.writes), ["pointer", ""]);

					tui.terminal.sendInput(sgrMove(nextCol, 3));
					assert.deepStrictEqual(osc22Writes(tui.writes), ["pointer", "", "pointer"]);

					tui.terminal.sendInput(sgrMove(inputCol, 2));
					assert.deepStrictEqual(osc22Writes(tui.writes), ["pointer", "", "pointer", "text"]);
				} finally {
					tui.stop();
				}
			},
		);
	});
});
