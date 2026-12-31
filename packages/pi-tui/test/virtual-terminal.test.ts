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

describe("VirtualTerminal scrollback", () => {
	it("reads different styles on identical rows inside and outside the viewport", async () => {
		const terminal = new VirtualTerminal(40, 2);
		terminal.write("ready\r\n\x1b[32mready\x1b[0m\r\nend");
		await terminal.flush();
		assert.deepStrictEqual(terminal.getScrollBuffer(), ["ready", "ready", "end"]);
		assert.strictEqual(terminal.getBufferCell(0, 0).fgMode, 0);
		assert.notStrictEqual(terminal.getBufferCell(0, 1).fgMode, 0);
		assert.deepStrictEqual(terminal.getBufferCell(0, 1), terminal.getCell(0, 0));
	});
});
