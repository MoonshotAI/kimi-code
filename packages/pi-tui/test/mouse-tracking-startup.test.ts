import assert from "node:assert";
import { describe, it } from "node:test";
import type { Terminal } from "../src/terminal.ts";
import { TuiAltScreen, type TuiAltScreenOptions } from "../src/tui-alt-screen.ts";
import type { TuiBase } from "../src/tui.ts";
import { TuiDomScreen } from "../src/tui-dom-screen.ts";

class RecordingTerminal implements Terminal {
	readonly events: Array<{ type: "write"; data: string } | { type: "start" } | { type: "stop" }> = [];
	readonly columns = 80;
	readonly rows = 24;
	readonly kittyProtocolActive = true;

	start(_onInput: (data: string) => void, _onResize: () => void): void {
		this.events.push({ type: "start" });
	}

	write(data: string): void {
		this.events.push({ type: "write", data });
	}

	stop(): void {
		this.events.push({ type: "stop" });
	}

	async drainInput(): Promise<void> {}
	moveBy(): void {}
	hideCursor(): void {}
	showCursor(): void {}
	clearLine(): void {}
	clearFromCursor(): void {}
	clearScreen(): void {}
	setTitle(): void {}
	setProgress(): void {}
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
		it(`${name} enables mouse tracking after terminal start`, (context) => {
			const terminal = new RecordingTerminal();
			const tui = create(terminal);
			context.mock.timers.enable({ apis: ["setTimeout"] });
			try {
				withPlatform("darwin", () => {
					tui.start();
					const { start, altScreen, mouse } = indexes(terminal);
					assert.ok(start >= 0);
					assert.ok(altScreen >= 0 && altScreen < start);
					assert.ok(mouse > start);
					assert.strictEqual(mouseEnableWrites(terminal).length, 1);
					context.mock.timers.tick(1000);
					assert.strictEqual(mouseEnableWrites(terminal).length, 1);
					tui.stop();

					terminal.events.length = 0;
					tui.start();
					const restarted = indexes(terminal);
					assert.ok(restarted.altScreen >= 0 && restarted.altScreen < restarted.start);
					assert.ok(restarted.mouse > restarted.start);
					tui.stop();
				});
			} finally {
				context.mock.timers.reset();
			}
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

		it(`${name} cancels pending Windows mouse retries on stop and restart`, (context) => {
			const terminal = new RecordingTerminal();
			const tui = create(terminal);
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
			const tui = create(terminal, { mouse: false });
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
