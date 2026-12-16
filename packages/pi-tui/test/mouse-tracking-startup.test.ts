import assert from "node:assert";
import { describe, it } from "node:test";
import type { Terminal } from "../src/terminal.ts";
import { TuiAltScreen, type TuiAltScreenOptions } from "../src/tui-alt-screen.ts";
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

const renderers: Array<[string, (terminal: Terminal, options?: TuiAltScreenOptions) => TuiBase]> = [
	["TuiAltScreen", (terminal, options) => new TuiAltScreen(terminal, undefined, undefined, options)],
	["TuiDomScreen", (terminal, options) => new TuiDomScreen(terminal, options)],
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

function indexes(terminal: RecordingTerminal) {
	return {
		start: terminal.events.findIndex((event) => event.type === "start"),
		altScreen: terminal.events.findIndex(
			(event) => event.type === "write" && event.data.includes("\x1b[?1049h"),
		),
		mouse: terminal.events.findIndex(
			(event) => event.type === "write" && event.data.includes("\x1b[?1000h"),
		),
	};
}

describe("fullscreen mouse tracking startup", () => {
	for (const [name, create] of renderers) {
		it(`${name} keeps pre-start mouse tracking by default`, (context) => {
			const terminal = new RecordingTerminal();
			const tui = create(terminal);
			context.mock.timers.enable({ apis: ["setTimeout"] });
			try {
				withPlatform("win32", () => {
					tui.start();
					const { start, altScreen, mouse } = indexes(terminal);
					assert.ok(start >= 0);
					assert.strictEqual(altScreen, mouse);
					assert.ok(mouse < start);
					assert.strictEqual(mouseEnableWrites(terminal).length, 1);
					context.mock.timers.tick(1000);
					assert.strictEqual(mouseEnableWrites(terminal).length, 1);
					tui.stop();
				});
			} finally {
				context.mock.timers.reset();
			}
		});

		it(`${name} enables mouse tracking after terminal start when opted in`, () => {
			withPlatform("darwin", () => {
				const terminal = new RecordingTerminal();
				const tui = create(terminal, { mouseTrackingAfterTerminalStart: true });
				tui.start();
				const { start, altScreen, mouse } = indexes(terminal);
				assert.ok(start >= 0);
				assert.ok(altScreen >= 0 && altScreen < start);
				assert.ok(mouse > start);
				assert.strictEqual(mouseEnableWrites(terminal).length, 1);
				tui.stop();

				terminal.events.length = 0;
				tui.start();
				const restarted = indexes(terminal);
				assert.ok(restarted.altScreen >= 0 && restarted.altScreen < restarted.start);
				assert.ok(restarted.mouse > restarted.start);
				tui.stop();
			});
		});

		it(`${name} retries mouse tracking at 50ms and 200ms on Windows when opted in`, (context) => {
			const terminal = new RecordingTerminal();
			const tui = create(terminal, { mouseTrackingAfterTerminalStart: true });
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

		it(`${name} cancels pending Windows mouse retries on stop and restart`, (context) => {
			const terminal = new RecordingTerminal();
			const tui = create(terminal, { mouseTrackingAfterTerminalStart: true });
			context.mock.timers.enable({ apis: ["setTimeout"] });
			try {
				withPlatform("win32", () => {
					tui.start();
					context.mock.timers.tick(30);
					tui.stop({ preserveScreen: true });
					terminal.events.length = 0;
					context.mock.timers.tick(1000);
					assert.strictEqual(mouseEnableWrites(terminal).length, 0);

					terminal.events.length = 0;
					tui.start();
					context.mock.timers.tick(50);
					assert.strictEqual(mouseEnableWrites(terminal).length, 2);
					tui.stop();
					terminal.events.length = 0;
					context.mock.timers.tick(1000);
					assert.strictEqual(mouseEnableWrites(terminal).length, 0);

					terminal.events.length = 0;
					tui.start();
					context.mock.timers.tick(25);
					terminal.events.length = 0;
					tui.start();
					assert.strictEqual(mouseEnableWrites(terminal).length, 1);
					context.mock.timers.tick(25);
					assert.strictEqual(mouseEnableWrites(terminal).length, 1);
					context.mock.timers.tick(25);
					assert.strictEqual(mouseEnableWrites(terminal).length, 2);
					context.mock.timers.tick(150);
					assert.strictEqual(mouseEnableWrites(terminal).length, 3);
					context.mock.timers.tick(1000);
					assert.strictEqual(mouseEnableWrites(terminal).length, 3);
					tui.stop();
				});
			} finally {
				context.mock.timers.reset();
			}
		});

		it(`${name} writes no mouse tracking when mouse is disabled`, (context) => {
			const terminal = new RecordingTerminal();
			const tui = create(terminal, { mouse: false, mouseTrackingAfterTerminalStart: true });
			context.mock.timers.enable({ apis: ["setTimeout"] });
			try {
				withPlatform("win32", () => {
					tui.start();
					context.mock.timers.tick(1000);
					assert.strictEqual(mouseEnableWrites(terminal).length, 0);
					tui.stop();
				});
			} finally {
				context.mock.timers.reset();
			}
		});
	}
});
