import { afterEach, describe, expect, it } from "bun:test";
import type { TUI } from "../src/tui.ts";
import { TuiMainScreen } from "../src/tui-main-screen.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

describe("TUI suspend signal handler", () => {
	const baseline = process.listenerCount("SIGTSTP");
	let tui: TUI | undefined;

	afterEach(() => {
		tui?.stop();
		tui = undefined;
	});

	it("calls the handler on SIGTSTP only while started", () => {
		let calls = 0;
		tui = new TuiMainScreen(new VirtualTerminal(40, 10));
		tui.setSuspendSignalHandler(() => calls++);
		tui.start();
		expect(process.listenerCount("SIGTSTP")).toBe(baseline + 1);
		process.emit("SIGTSTP", "SIGTSTP");
		expect(calls).toBe(1);

		tui.stop();
		expect(process.listenerCount("SIGTSTP")).toBe(baseline);

		tui.start();
		expect(process.listenerCount("SIGTSTP")).toBe(baseline + 1);
	});

	it("does not register a listener before the first start()", () => {
		tui = new TuiMainScreen(new VirtualTerminal(40, 10));
		tui.setSuspendSignalHandler(() => {});
		expect(process.listenerCount("SIGTSTP")).toBe(baseline);

		tui.start();
		expect(process.listenerCount("SIGTSTP")).toBe(baseline + 1);
	});

	it("keeps the listener until stop() has restored the terminal", () => {
		const counts: number[] = [];
		class RecordingTerminal extends VirtualTerminal {
			override stop(): void {
				counts.push(process.listenerCount("SIGTSTP"));
				super.stop();
			}
		}
		tui = new TuiMainScreen(new RecordingTerminal(40, 10));
		tui.setSuspendSignalHandler(() => {});
		tui.start();
		tui.stop();
		expect(counts).toEqual([baseline + 1]);
		expect(process.listenerCount("SIGTSTP")).toBe(baseline);
	});

	it("does not remove the listener while it stays needed", () => {
		let removals = 0;
		const countRemovals = (event: string | symbol) => {
			if (event === "SIGTSTP") removals++;
		};
		tui = new TuiMainScreen(new VirtualTerminal(40, 10));
		tui.setSuspendSignalHandler(() => {});
		tui.start();
		process.on("removeListener", countRemovals);
		try {
			tui.setSuspendSignalHandler(() => {});
			tui.start();
		} finally {
			process.off("removeListener", countRemovals);
		}
		expect(removals).toBe(0);
		expect(process.listenerCount("SIGTSTP")).toBe(baseline + 1);
	});

	it("does not register a listener twice when start() runs again", () => {
		tui = new TuiMainScreen(new VirtualTerminal(40, 10));
		tui.setSuspendSignalHandler(() => {});
		tui.start();
		tui.start();
		expect(process.listenerCount("SIGTSTP")).toBe(baseline + 1);
	});

	it("applies a handler set or cleared while started immediately", () => {
		tui = new TuiMainScreen(new VirtualTerminal(40, 10));
		tui.start();
		expect(process.listenerCount("SIGTSTP")).toBe(baseline);

		tui.setSuspendSignalHandler(() => {});
		expect(process.listenerCount("SIGTSTP")).toBe(baseline + 1);

		tui.setSuspendSignalHandler(undefined);
		expect(process.listenerCount("SIGTSTP")).toBe(baseline);
	});

	it("does not register a listener when a handler is set while stopped", () => {
		tui = new TuiMainScreen(new VirtualTerminal(40, 10));
		tui.start();
		tui.stop();
		tui.setSuspendSignalHandler(() => {});
		expect(process.listenerCount("SIGTSTP")).toBe(baseline);
	});
});
