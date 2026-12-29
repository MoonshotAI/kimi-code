import assert from "node:assert";
import { describe, it } from "node:test";
import { VirtualTerminal } from "./virtual-terminal.ts";

describe("VirtualTerminal replies", () => {
	it("answers device attribute and cursor position queries only while someone listens", async () => {
		const terminal = new VirtualTerminal(40, 10);
		const replies: string[] = [];
		terminal.write("\x1b[c");
		await terminal.flush();
		const stop = terminal.onReply((data) => replies.push(data));
		terminal.write("\x1b[3;5H\x1b[6n\x1b[c");
		await terminal.flush();
		stop();
		terminal.write("\x1b[c");
		await terminal.flush();
		assert.deepStrictEqual(replies, ["\x1b[3;5R", "\x1b[?1;2c"]);
	});
});

describe("VirtualTerminal widths", () => {
	it("moves the cursor as far as Terminal.app does past each symbol", async () => {
		// The cursor positions that Terminal.app 470.2 reported.
		const columns = { "⚠️": 1, "✔️": 1, "ℹ️": 1, "❤️": 1, "▶️": 1, "⚠": 1, "•": 1, "✅": 2, "😀": 2, "中": 2, "🇨🇳": 2, "1️⃣": 2, "👨‍👩‍👧": 8 };
		for (const [symbol, width] of Object.entries(columns)) {
			const terminal = new VirtualTerminal(20, 1, { terminalAppWidths: true });
			terminal.write(symbol);
			await terminal.flush();
			assert.strictEqual(terminal.getCursorPosition().x, width, symbol);
		}
	});
});
