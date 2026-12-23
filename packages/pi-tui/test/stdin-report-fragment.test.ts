import assert from "node:assert";
import { describe, it } from "node:test";
import { Editor } from "../src/components/editor.ts";
import { isKeyRelease, matchesKey } from "../src/keys.ts";
import { ProcessTerminal } from "../src/terminal.ts";
import { isKeyPressOrPaste, StdinBuffer } from "../src/stdin-buffer.ts";
import { getCellDimensions, setCellDimensions } from "../src/terminal-image.ts";
import type { TUI } from "../src/tui.ts";
import { TuiMainScreen } from "../src/tui-main-screen.ts";
import { defaultEditorTheme } from "./test-themes.ts";

type TestContext = Parameters<NonNullable<Parameters<typeof it>[1]>>[0];

function collectSequences(buffer: StdinBuffer): string[] {
	const sequences: string[] = [];
	buffer.on("data", (sequence) => sequences.push(sequence));
	return sequences;
}

function typedText(sequences: string[]): string {
	return sequences.filter((sequence) => sequence.length === 1 && sequence.charCodeAt(0) >= 0x20).join("");
}

const timerContexts = new WeakSet<TestContext>();

function feedWithDelays(t: TestContext, chunks: string[], delayMs = 500): string[] {
	if (!timerContexts.has(t)) {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		timerContexts.add(t);
	}
	const buffer = new StdinBuffer();
	const sequences = collectSequences(buffer);
	try {
		for (const chunk of chunks) {
			buffer.process(chunk);
			t.mock.timers.tick(delayMs);
		}
		return sequences;
	} finally {
		buffer.destroy();
	}
}

const reports = [
	{ name: "cell size reply", report: "\x1b[6;16;8t", header: "\x1b[6;16;" },
	{ name: "Kitty key release", report: "\x1b[116;1:3u", header: "\x1b[116;1:" },
	{ name: "SGR wheel press", report: "\x1b[<65;48;39M", header: "\x1b[<65;" },
	{ name: "SGR wheel release", report: "\x1b[<65;48;39m", header: "\x1b[<65;" },
];

describe("StdinBuffer delayed CSI report tails", () => {
	for (const { name, report, header } of reports) {
		it(`emits a ${name} as one sequence when it splits after its header past the timeout`, (t) => {
			for (let split = header.length; split < report.length; split++) {
				const sequences = feedWithDelays(t, [report.slice(0, split), report.slice(split)]);
				assert.deepStrictEqual(sequences, [report], `split at ${split}`);
			}
		});
	}

	it("reassembles a cell size reply that arrives in several delayed chunks", (t) => {
		assert.deepStrictEqual(feedWithDelays(t, ["\x1b[6;16;", "8", "t"]), ["\x1b[6;16;8t"]);
	});

	it("keeps a delayed Kitty release a release event and not keyboard activity", (t) => {
		const sequences = feedWithDelays(t, ["\x1b[116;1:3", "u"]);
		assert.deepStrictEqual(sequences, ["\x1b[116;1:3u"]);
		assert.equal(isKeyRelease(sequences[0]!), true);
		assert.equal(isKeyPressOrPaste(sequences[0]!), false);
	});

	it("completes a Kitty navigation key release on its own final byte", (t) => {
		assert.deepStrictEqual(feedWithDelays(t, ["\x1b[6;1:3", "~"]), ["\x1b[6;1:3~"]);
	});

	it("merges a trailing t typed after a truncated cell size reply into the reply (documented tradeoff)", (t) => {
		const sequences = feedWithDelays(t, ["\x1b[6;16;8", "t"]);
		assert.deepStrictEqual(sequences, ["\x1b[6;16;8t"]);
		assert.equal(isKeyPressOrPaste(sequences[0]!), false);
	});
});

describe("StdinBuffer input after a truncated CSI report", () => {
	const truncatedReports = ["\x1b[6;16;8", "\x1b[116;1:", "\x1b[<65;48;"];

	for (const truncated of truncatedReports) {
		describe(JSON.stringify(truncated), () => {
			it("delivers text typed afterwards without swallowing it", (t) => {
				assert.equal(typedText(feedWithDelays(t, [truncated, "hello"])), "hello");
			});

			it("delivers Backspace, Enter, and Ctrl+C", (t) => {
				assert.deepStrictEqual(feedWithDelays(t, [truncated, "\x7f\r\x03"]), ["\x7f", "\r", "\x03"]);
			});

			it("delivers a lone Escape after the escape timeout", (t) => {
				const sequences = feedWithDelays(t, [truncated, "\x1b", "x"], 20);
				assert.deepStrictEqual(sequences, ["\x1b", "x"]);
				assert.equal(matchesKey(sequences[0]!, "escape"), true);
			});

			it("delivers Page Up and arrow keys as whole keys", (t) => {
				for (const key of ["\x1b[5~", "\x1b[A", "\x1b[1;5A"]) {
					assert.deepStrictEqual(feedWithDelays(t, [truncated, key]), [key], key);
				}
			});

			it("drops the report on CAN or SUB and keeps later input", (t) => {
				for (const cancel of ["\x18", "\x1a"]) {
					assert.deepStrictEqual(feedWithDelays(t, [truncated, `${cancel}ok`]), ["o", "k"], JSON.stringify(cancel));
				}
			});
		});
	}
});

describe("StdinBuffer legacy Alt+[ followed by fast typing", () => {
	for (const { chunk, later, typed } of [
		{ chunk: "\x1b[6", later: "hello", typed: "hello" },
		{ chunk: "\x1b[1", later: "23 apples", typed: "23 apples" },
		{ chunk: "\x1b[<65", later: "hello", typed: "hello" },
	]) {
		it(`keeps ${JSON.stringify(later)} typed after ${JSON.stringify(chunk)} on the sequence timeout`, (t) => {
			assert.equal(typedText(feedWithDelays(t, [chunk, later])), typed);
		});
	}
});

class PipeProcessTerminal extends ProcessTerminal {
	override get columns(): number {
		return 80;
	}

	override get rows(): number {
		return 24;
	}

	override write(_data: string): void {}

	override start(onInput: (data: string) => void, _onResize: () => void): void {
		(this as unknown as { inputHandler?: (data: string) => void }).inputHandler = onInput;
		(this as unknown as { setupStdinBuffer(): void }).setupStdinBuffer();
	}

	override stop(): void {}

	feed(data: string): void {
		(this as unknown as { stdinDataHandler?: (data: string) => void }).stdinDataHandler?.(data);
	}
}

describe("TUI draft, cell size, and focus recovery with delayed CSI report tails", () => {
	function setupHarness(t: TestContext) {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const previousCellDimensions = getCellDimensions();
		const terminal = new PipeProcessTerminal();
		const tui: TUI = new TuiMainScreen(terminal);
		const editor = new Editor(tui, defaultEditorTheme);
		const seenInputs: string[] = [];
		let focusRecoveries = 0;

		tui.recoverTerminalFocus = () => {
			focusRecoveries++;
		};
		tui.addInputListener((data) => {
			seenInputs.push(data);
			return undefined;
		});
		tui.setFocus(editor);
		editor.setText("ab");
		tui.start();

		return {
			terminal,
			editor,
			seenInputs,
			focusRecoveries: () => focusRecoveries,
			cleanup: () => {
				tui.stop();
				setCellDimensions(previousCellDimensions);
				t.mock.timers.reset();
			},
		};
	}

	it("applies a delayed cell size reply without touching the draft or recovering focus", (t) => {
		const harness = setupHarness(t);
		try {
			harness.terminal.feed("\x1b[6;22;");
			t.mock.timers.tick(500);
			harness.terminal.feed("10t");

			assert.equal(harness.editor.getText(), "ab");
			assert.equal(harness.focusRecoveries(), 0);
			assert.deepStrictEqual(getCellDimensions(), { widthPx: 10, heightPx: 22 });
		} finally {
			harness.cleanup();
		}
	});

	it("keeps delayed Kitty release and wheel tails out of the draft and focus recovery", (t) => {
		const harness = setupHarness(t);
		try {
			harness.terminal.feed("\x1b[116;1:3");
			t.mock.timers.tick(500);
			harness.terminal.feed("u");
			harness.terminal.feed("\x1b[<65;48;");
			t.mock.timers.tick(500);
			harness.terminal.feed("39M");

			assert.equal(harness.editor.getText(), "ab");
			assert.equal(harness.focusRecoveries(), 0);
			assert.ok(harness.seenInputs.includes("\x1b[116;1:3u"));
			assert.ok(harness.seenInputs.includes("\x1b[<65;48;39M"));
		} finally {
			harness.cleanup();
		}
	});

	it("types text and applies Backspace after a truncated report that never completes", (t) => {
		const harness = setupHarness(t);
		try {
			harness.terminal.feed("\x1b[6;16;8");
			t.mock.timers.tick(500);
			harness.terminal.feed("\x7f");
			harness.terminal.feed("hello");

			assert.equal(harness.editor.getText(), "ahello");
		} finally {
			harness.cleanup();
		}
	});
});
