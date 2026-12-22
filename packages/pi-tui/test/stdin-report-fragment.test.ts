import assert from "node:assert";
import { describe, it } from "node:test";
import { Editor } from "../src/components/editor.ts";
import { isKeyRelease, matchesKey } from "../src/keys.ts";
import { ProcessTerminal } from "../src/terminal.ts";
import { isKeyPressOrPaste, StdinBuffer } from "../src/stdin-buffer.ts";
import { getCellDimensions } from "../src/terminal-image.ts";
import type { TUI } from "../src/tui.ts";
import { TuiMainScreen } from "../src/tui-main-screen.ts";
import { defaultEditorTheme } from "./test-themes.ts";

function collectSequences(buffer: StdinBuffer): string[] {
	const sequences: string[] = [];
	buffer.on("data", (sequence) => sequences.push(sequence));
	return sequences;
}

describe("StdinBuffer terminal report fragments", () => {
	for (const report of ["\x1b[6;16;8t", "\x1b[8;24;80t"]) {
		it(`emits ${JSON.stringify(report)} as one sequence at every split past ESC[ across timeouts`, (t) => {
			t.mock.timers.enable({ apis: ["setTimeout"] });
			const minSplit = 3;
			for (let split = minSplit; split < report.length; split++) {
				const buffer = new StdinBuffer();
				const sequences = collectSequences(buffer);
				try {
					buffer.process(report.slice(0, split));
					t.mock.timers.tick(500);
					buffer.process(report.slice(split));
					assert.deepStrictEqual(sequences, [report], `split at ${split}`);
				} finally {
					buffer.destroy();
				}
			}
		});
	}

	it("reassembles multi-chunk cell size replies separated by expired timeouts", (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const buffer = new StdinBuffer();
		const sequences = collectSequences(buffer);
		try {
			for (const part of ["\x1b[6;", "16;", "8", "t"]) {
				buffer.process(part);
				t.mock.timers.tick(500);
			}
			assert.deepStrictEqual(sequences, ["\x1b[6;16;8t"]);
		} finally {
			buffer.destroy();
		}
	});

	it("emits Kitty release sequences as one release event across delayed splits", (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const report = "\x1b[116;1:3u";
		const minSplit = 3;
		for (let split = minSplit; split < report.length; split++) {
			const buffer = new StdinBuffer();
			const sequences = collectSequences(buffer);
			try {
				buffer.process(report.slice(0, split));
				t.mock.timers.tick(500);
				buffer.process(report.slice(split));
				assert.deepStrictEqual(sequences, [report], `split at ${split}`);
				assert.equal(isKeyRelease(sequences[0]!), true);
			} finally {
				buffer.destroy();
			}
		}
	});

	for (const report of ["\x1b[<65;48;39M", "\x1b[<65;48;39m"]) {
		it(`emits SGR wheel report ${JSON.stringify(report)} as one sequence at every split after the CSI introducer across timeouts`, (t) => {
			t.mock.timers.enable({ apis: ["setTimeout"] });
			const minSplit = 3;
			for (let split = minSplit; split < report.length; split++) {
				const buffer = new StdinBuffer();
				const sequences = collectSequences(buffer);
				try {
					buffer.process(report.slice(0, split));
					t.mock.timers.tick(500);
					buffer.process(report.slice(split));
					assert.deepStrictEqual(sequences, [report], `split at ${split}`);
				} finally {
					buffer.destroy();
				}
			}
		});
	}

	for (const truncated of ["\x1b[6;16;8", "\x1b[<65;48;"]) {
		describe(`real keys after a truncated report ${JSON.stringify(truncated)}`, () => {
			it("keeps Backspace working without inserting stale bytes", (t) => {
				t.mock.timers.enable({ apis: ["setTimeout"] });
				const buffer = new StdinBuffer();
				const sequences = collectSequences(buffer);
				try {
					buffer.process(truncated);
					t.mock.timers.tick(500);
					buffer.process("\x7f");
					buffer.process("a");
					assert.deepStrictEqual(sequences, ["\x7f", "a"]);
				} finally {
					buffer.destroy();
				}
			});

			it("keeps Enter and Ctrl+C working", (t) => {
				t.mock.timers.enable({ apis: ["setTimeout"] });
				const buffer = new StdinBuffer();
				const sequences = collectSequences(buffer);
				try {
					buffer.process(truncated);
					t.mock.timers.tick(500);
					buffer.process("\r\x03");
					assert.deepStrictEqual(sequences, ["\r", "\x03"]);
				} finally {
					buffer.destroy();
				}
			});

			it("recovers a lone Escape key press after escapeTimeout", (t) => {
				t.mock.timers.enable({ apis: ["setTimeout"] });
				const buffer = new StdinBuffer();
				const sequences = collectSequences(buffer);
				try {
					buffer.process(truncated);
					t.mock.timers.tick(500);
					buffer.process("\x1b");
					t.mock.timers.tick(20);
					buffer.process("x");
					assert.deepStrictEqual(sequences, ["\x1b", "x"]);
					assert.equal(matchesKey(sequences[0]!, "escape"), true);
				} finally {
					buffer.destroy();
				}
			});

			it("passes Page Up and modified arrow sequences through as whole keys", (t) => {
				t.mock.timers.enable({ apis: ["setTimeout"] });
				for (const key of ["\x1b[5~", "\x1b[A", "\x1b[1;5A"]) {
					const buffer = new StdinBuffer();
					const sequences = collectSequences(buffer);
					try {
						buffer.process(truncated);
						t.mock.timers.tick(500);
						buffer.process(key);
						assert.deepStrictEqual(sequences, [key], key);
					} finally {
						buffer.destroy();
					}
				}
			});

			it("drops the stale report on CAN and SUB without swallowing later input", (t) => {
				t.mock.timers.enable({ apis: ["setTimeout"] });
				for (const cancel of ["\x18", "\x1a"]) {
					const buffer = new StdinBuffer();
					const sequences = collectSequences(buffer);
					try {
						buffer.process(truncated);
						t.mock.timers.tick(500);
						buffer.process(`${cancel}ok`);
						assert.deepStrictEqual(sequences, ["o", "k"]);
					} finally {
						buffer.destroy();
					}
				}
			});
		});
	}

	it("merges a matching trailing t into the CSI report instead of a separate key event (documented tradeoff)", (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const buffer = new StdinBuffer();
		const sequences = collectSequences(buffer);
		try {
			buffer.process("\x1b[6;16;8");
			t.mock.timers.tick(500);
			buffer.process("t");
			assert.deepStrictEqual(sequences, ["\x1b[6;16;8t"]);
			assert.equal(isKeyPressOrPaste(sequences[0]!), false);
		} finally {
			buffer.destroy();
		}
	});

	it("does not treat ordinary letters after an incomplete SGR prefix as part of the mouse report", (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const buffer = new StdinBuffer();
		const sequences = collectSequences(buffer);
		try {
			buffer.process("\x1b[<65;48;");
			t.mock.timers.tick(500);
			buffer.process("a");
			assert.deepStrictEqual(sequences, ["a"]);
		} finally {
			buffer.destroy();
		}
	});

	it("completes modified navigation keys with parameter prefixes on their own final byte", (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const buffer = new StdinBuffer();
		const sequences = collectSequences(buffer);
		try {
			buffer.process("\x1b[6;2");
			t.mock.timers.tick(500);
			buffer.process("~");
			assert.deepStrictEqual(sequences, ["\x1b[6;2~"]);
			buffer.process("\x1b[6~");
			assert.deepStrictEqual(sequences, ["\x1b[6;2~", "\x1b[6~"]);
		} finally {
			buffer.destroy();
		}
	});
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

describe("ProcessTerminal report fragment reassembly", () => {
	it("forwards a timed-out bare CSI introducer once without duplicating or swallowing later input", (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const terminal = new PipeProcessTerminal();
		const inputs: string[] = [];
		try {
			terminal.start((data) => inputs.push(data), () => {});
			terminal.feed("\x1b[");
			t.mock.timers.tick(50);
			assert.deepStrictEqual(inputs, ["\x1b["]);
			t.mock.timers.tick(200);
			terminal.feed("x");
			assert.deepStrictEqual(inputs, ["\x1b[", "x"]);
		} finally {
			terminal.stop();
		}
	});
});

describe("TUI draft, cell size, and focus recovery with split terminal reports", () => {
	function setupHarness(t: Parameters<Parameters<typeof it>[1]>[0]) {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const terminal = new PipeProcessTerminal();
		const tui: TUI = new TuiMainScreen(terminal);
		const editor = new Editor(tui, defaultEditorTheme);
		let focusRecoveries = 0;
		const seenInputs: string[] = [];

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
			tui,
			editor,
			seenInputs,
			getFocusRecoveries: () => focusRecoveries,
			cleanup: () => {
				tui.stop();
				t.mock.timers.reset();
			},
		};
	}

	it("handles complete and delayed split cell size reports without touching draft or focus", (t) => {
		const harness = setupHarness(t);
		try {
			const initialWidth = getCellDimensions().widthPx;
			harness.terminal.feed("\x1b[6;22;");
			t.mock.timers.tick(500);
			harness.terminal.feed("10t");
			assert.equal(harness.editor.getText(), "ab");
			assert.equal(harness.getFocusRecoveries(), 0);
			assert.notDeepEqual(getCellDimensions(), { widthPx: initialWidth, heightPx: 0 });

			harness.terminal.feed("\x1b[6;16;8t");
			assert.equal(harness.editor.getText(), "ab");
			assert.equal(harness.getFocusRecoveries(), 0);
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
			assert.equal(harness.getFocusRecoveries(), 0);
			assert.ok(harness.seenInputs.includes("\x1b[116;1:3u"));
			assert.ok(harness.seenInputs.includes("\x1b[<65;48;39M"));
			assert.ok(!harness.seenInputs.includes("u"));
			assert.ok(!harness.seenInputs.includes("M"));
		} finally {
			harness.cleanup();
		}
	});

	it("still delivers Backspace, Escape, and Page Up after a delayed truncated report", (t) => {
		const harness = setupHarness(t);
		try {
			harness.terminal.feed("\x1b[6;16;8");
			t.mock.timers.tick(500);
			harness.terminal.feed("\x7f");
			assert.equal(harness.editor.getText(), "a");

			harness.terminal.feed("\x1b[6;16;");
			t.mock.timers.tick(500);
			harness.terminal.feed("\x1b");
			t.mock.timers.tick(20);
			assert.ok(harness.seenInputs.includes("\x1b"));

			harness.seenInputs.length = 0;
			harness.terminal.feed("\x1b[6;1");
			t.mock.timers.tick(500);
			harness.terminal.feed("\x1b[5~");
			assert.ok(harness.seenInputs.includes("\x1b[5~"));
		} finally {
			harness.cleanup();
		}
	});
});
