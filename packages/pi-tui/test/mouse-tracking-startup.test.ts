import assert from "node:assert";
import { describe, it } from "node:test";
import type { Terminal } from "../src/terminal.ts";
import { TuiAltScreen } from "../src/tui-alt-screen.ts";
import type { TuiBase } from "../src/tui.ts";
import { TuiDomScreen } from "../src/tui-dom-screen.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

class RecordingTerminal extends VirtualTerminal {
	readonly events: Array<{ type: "write"; data: string } | { type: "start" } | { type: "stop" }> = [];

	override start(onInput: (data: string) => void, onResize: () => void): void {
		this.events.push({ type: "start" });
		super.start(onInput, onResize);
	}

	override write(data: string): void {
		this.events.push({ type: "write", data });
		super.write(data);
	}

	override stop(): void {
		this.events.push({ type: "stop" });
		super.stop();
	}
}

const renderers: Array<[string, (terminal: Terminal) => TuiBase]> = [
	["TuiAltScreen", (terminal) => new TuiAltScreen(terminal)],
	["TuiDomScreen", (terminal) => new TuiDomScreen(terminal)],
];

function withPlatform<T>(platform: NodeJS.Platform, run: () => T): T {
	const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
	assert.ok(descriptor);
	Object.defineProperty(process, "platform", { configurable: true, value: platform });
	try {
		return run();
	} finally {
		Object.defineProperty(process, "platform", descriptor);
	}
}

function mouseEnableWrites(terminal: RecordingTerminal): string[] {
	return terminal.events
		.filter(
			(event): event is { type: "write"; data: string } =>
				event.type === "write" && event.data.includes("\x1b[?1000h"),
		)
		.map((event) => event.data);
}

describe("fullscreen mouse tracking startup", () => {
	for (const [name, create] of renderers) {
		it(`${name} enables mouse tracking after terminal start`, () => {
			withPlatform("darwin", () => {
				const terminal = new RecordingTerminal();
				const tui = create(terminal);
				tui.start();
				const startIndex = terminal.events.findIndex((event) => event.type === "start");
				const mouseIndex = terminal.events.findIndex(
					(event) => event.type === "write" && event.data.includes("\x1b[?1000h"),
				);
				assert.ok(startIndex >= 0);
				assert.ok(mouseIndex > startIndex);
				assert.strictEqual(mouseEnableWrites(terminal).length, 1);
				tui.stop();
			});
		});

		it(`${name} retries mouse tracking at 50ms and 200ms on Windows`, (context) => {
			const terminal = new RecordingTerminal();
			const tui = create(terminal);
			context.mock.timers.enable({ apis: ["setTimeout"] });
			try {
				withPlatform("win32", () => {
					tui.start();
					assert.strictEqual(mouseEnableWrites(terminal).length, 1);
					context.mock.timers.tick(49);
					assert.strictEqual(mouseEnableWrites(terminal).length, 1);
					context.mock.timers.tick(1);
					assert.strictEqual(mouseEnableWrites(terminal).length, 2);
					context.mock.timers.tick(150);
					assert.strictEqual(mouseEnableWrites(terminal).length, 3);
					context.mock.timers.tick(1000);
					assert.strictEqual(mouseEnableWrites(terminal).length, 3);
					const sequences = mouseEnableWrites(terminal);
					assert.ok(sequences.every((sequence) => sequence === sequences[0]));
					tui.stop();
				});
			} finally {
				context.mock.timers.reset();
			}
		});

		it(`${name} cancels pending Windows mouse retries on stop`, (context) => {
			const terminal = new RecordingTerminal();
			const tui = create(terminal);
			context.mock.timers.enable({ apis: ["setTimeout"] });
			try {
				withPlatform("win32", () => {
					tui.start();
					tui.stop();
					const writesAtStop = terminal.events.length;
					context.mock.timers.tick(1000);
					assert.strictEqual(terminal.events.length, writesAtStop);
					assert.strictEqual(mouseEnableWrites(terminal).length, 1);
					assert.ok(
						terminal.events.some(
							(event) => event.type === "write" && event.data.includes("\x1b[?1006l"),
						),
					);
				});
			} finally {
				context.mock.timers.reset();
			}
		});
	}
});
