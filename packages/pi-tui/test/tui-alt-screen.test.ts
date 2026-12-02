import { expect, describe, it, setSystemTime } from "bun:test";
import {
	AltScreenSearchComponent,
	AltScreenSearchIndex,
	findAltScreenSearchMatches,
} from "../src/alt-screen-search.ts";
import { Box } from "../src/components/box.ts";
import { Editor } from "../src/components/editor.ts";
import { HStack } from "../src/components/h-stack.ts";
import { Image } from "../src/components/image.ts";
import { MouseRegion } from "../src/components/mouse-region.ts";
import { ScrollView } from "../src/components/scroll-view.ts";
import { SelectList } from "../src/components/select-list.ts";
import { Text } from "../src/components/text.ts";
import { VStack } from "../src/components/v-stack.ts";
import { getKeybindings, KeybindingsManager, setKeybindings, TUI_KEYBINDINGS } from "../src/keybindings.ts";
import {
	encodeKitty,
	hyperlink,
	registerKittyImageMetadata,
	resetCapabilitiesCache,
	setCapabilities,
} from "../src/terminal-image.ts";
import { CURSOR_MARKER, type TuiMouseEvent } from "../src/tui.ts";
import { TuiAltScreen } from "../src/tui-alt-screen.ts";
import { stripTerminalSequences, visibleWidth } from "../src/utils.ts";
import { defaultEditorTheme } from "./test-themes.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

const OSC133_ZONE_START = "\x1b]133;A\x07";

class InputOverlay {
	focused = false;
	inputs: string[] = [];

	handleInput(data: string): void {
		this.inputs.push(data);
	}

	render(): string[] {
		return ["overlay"];
	}

	invalidate(): void {}
}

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

describe("TuiAltScreen", () => {
	it("does not leak cursor markers while selecting after the caret", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, { copyOnSelect: false });
		// Regression for #9257 and #9332: selection slicing must not duplicate cursor markers.
		tui.addChild({
			render: () => [`ab${CURSOR_MARKER}cdefghij`],
			invalidate() {},
		});

		tui.start();
		await terminal.waitForRender();
		const eventCount = terminal.events.length;

		terminal.sendInput("\x1b[<0;5;1M");
		terminal.sendInput("\x1b[<32;7;1M");
		await terminal.waitForRender();

		const output = terminal.events
			.slice(eventCount)
			.filter((event) => event.type === "write")
			.map((event) => event.data)
			.join("");
		expect(output.includes("\x1b[7m")).toBe(true);
		expect(output.includes(CURSOR_MARKER)).toBe(false);
		terminal.sendInput("\x1b[<0;7;1m");
		tui.stop();
	});

	it("preserves word selections when an effect adds or removes leading content padding", async () => {
		const terminal = new VirtualTerminal(30, 6);
		const copied: string[] = [];
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			copyOnSelect: false,
			copySelection: async (text) => {
				copied.push(text);
				return true;
			},
		});
		let pinned = false;
		let requested = false;
		const body = {
			render: () => (pinned ? ["alpha", "beta"] : ["", "alpha", "beta"]),
			invalidate() {},
		};
		const header = { render: () => (pinned ? ["heading"] : []), invalidate() {} };
		tui.setLayoutRoot(
			new VStack([
				{ component: header, shrink: 0 },
				{ component: new ScrollView(body), basis: 0, grow: 1 },
			]),
		);
		tui.addLayoutEffect(() => {
			if (pinned === requested) return;
			pinned = requested;
			tui.requestRender();
		});
		tui.start();
		await terminal.waitForRender();
		for (let click = 0; click < 2; click++) {
			terminal.sendInput("\x1b[<0;2;2M");
			terminal.sendInput("\x1b[<0;2;2m");
		}
		requested = true;
		tui.renderNow();
		await tui.copyActiveSelectionToClipboard();
		requested = false;
		tui.renderNow();
		await tui.copyActiveSelectionToClipboard();
		expect(copied).toStrictEqual(["alpha", "alpha"]);
		tui.stop();
	});

	it("settles layout effects before the first write and coalesces their render requests", async () => {
		const terminal = new RecordingTerminal(20, 3);
		const tui = new TuiAltScreen(terminal);
		let heading = "";
		let invalidations = 0;
		const header = { render: () => (heading ? [heading] : []), invalidate: () => invalidations++ };
		const scroll = new ScrollView(new Text("one\ntwo\nthree\nfour\nfive\nsix", 0, 0), { follow: "end" });
		tui.setLayoutRoot(
			new VStack([
				{ component: header, shrink: 0 },
				{ component: scroll, basis: 0, grow: 1 },
			]),
		);
		const observed: number[] = [];
		const dispose = tui.addLayoutEffect(() => {
			observed.push(scroll.scrollTop);
			expect(tui.viewportTop).toBe(scroll.scrollTop);
			const next = `top ${scroll.scrollTop}`;
			if (next === heading) return;
			heading = next;
			tui.requestRender();
			tui.requestRender();
		});
		tui.start();
		await terminal.waitForRender();
		expect(observed).toStrictEqual([3, 4, 4]);
		expect(terminal.getViewport().map((line) => line.trimEnd())).toStrictEqual(["top 4", "five", "six"]);
		expect(invalidations).toBe(0);
		const frames = terminal.events.filter((event) => event.type === "write" && event.data.includes("\x1b[?2026h"));
		expect(frames.length).toBe(1);
		dispose();
		scroll.scrollBy(-1);
		await terminal.waitForRender();
		expect(observed).toStrictEqual([3, 4, 4]);
		expect(terminal.getViewport()[1]?.trimEnd()).toBe("four");
		tui.stop();
	});

	it("honors a forced render requested from a layout effect without scheduling another frame", async () => {
		const terminal = new RecordingTerminal(20, 3);
		const tui = new TuiAltScreen(terminal);
		const scroll = new ScrollView(new Text("one\ntwo\nthree\nfour\nfive", 0, 0), { follow: "end" });
		tui.setLayoutRoot(scroll);
		tui.start();
		await terminal.waitForRender();
		const redraws = tui.fullRedraws;
		terminal.events.length = 0;
		let force = true;
		tui.addLayoutEffect(() => {
			if (!force) return;
			force = false;
			tui.requestRender(true);
		});
		tui.addLayoutEffect(() => expect(tui.viewportTop).toBe(scroll.scrollTop));
		tui.requestRender();
		await terminal.waitForRender();
		expect(tui.fullRedraws).toBe(redraws + 1);
		expect(terminal.events.filter((event) => event.type === "write").length).toBe(1);
		tui.stop();
	});

	it("bounds layout effects that keep requesting another pass", async () => {
		const terminal = new VirtualTerminal(20, 3);
		const tui = new TuiAltScreen(terminal);
		tui.start();
		await terminal.waitForRender();
		const dispose = tui.addLayoutEffect(() => tui.requestRender());
		expect(() => tui.renderNow()).toThrow(/Layout effects did not stabilize/);
		dispose();
		tui.renderNow();
		tui.stop();
	});

	it("retains the selected search occurrence when a layout effect shifts content rows", async () => {
		const terminal = new RecordingTerminal(60, 6);
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			searchCurrentMatchStyle: (text) => `\x1b[42m${text}\x1b[49m`,
		});
		let searching = false;
		let pinned = false;
		const body = {
			render: () => (pinned ? ["needle first", "needle second", "end"] : ["", "needle first", "needle second", "end"]),
			invalidate() {},
		};
		const header = { render: () => (pinned ? ["needle pill"] : []), invalidate() {} };
		const scroll = new ScrollView(body, { primary: true });
		tui.setLayoutRoot(
			new VStack([
				{ component: header, shrink: 0 },
				{ component: scroll, basis: 0, grow: 1 },
			]),
		);
		tui.addLayoutEffect(() => {
			if (!searching || pinned) return;
			pinned = true;
			tui.requestRender();
		});
		tui.start();
		await terminal.waitForRender();
		terminal.events.length = 0;
		searching = true;
		terminal.sendInput("\x1b[102;6u");
		terminal.sendInput("needle");
		await terminal.waitForRender();
		expect(terminal.getViewport().some((line) => line.includes("1/2"))).toBeTruthy();
		expect(
			terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b[42mneedle\x1b[49m first")),
		).toBeTruthy();
		expect(
			terminal.events.every((event) => event.type !== "write" || !event.data.includes("\x1b[42mneedle\x1b[49m pill")),
		).toBeTruthy();
		tui.stop();
	});

	it("renders a terminal-height viewport and preserves manual scroll position", async () => {
		const terminal = new VirtualTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		const text = new Text(Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0);
		tui.addChild(text);
		tui.start();
		await terminal.waitForRender();

		expect(terminal.getViewport().map((line) => line.trimEnd())).toStrictEqual([
			"line 7",
			"line 8",
			"line 9",
			"line 10",
		]);
		expect(tui.isFollowingOutput).toBe(true);

		terminal.sendInput("\x1b[<64;1;1M");
		await terminal.waitForRender();
		expect(terminal.getViewport().map((line) => line.trimEnd())).toStrictEqual([
			"line 6",
			"line 7",
			"line 8",
			"line 9",
		]);
		expect(tui.viewportTop).toBe(5);
		expect(tui.isFollowingOutput).toBe(false);

		text.setText(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"));
		tui.requestRender();
		await terminal.waitForRender();
		expect(terminal.getViewport().map((line) => line.trimEnd())).toStrictEqual([
			"line 6",
			"line 7",
			"line 8",
			"line 9",
		]);

		tui.stop();
	});

	it("shows a clickable jump-to-end indicator on the transcript's last row while scrolled up", async () => {
		const terminal = new VirtualTerminal(30, 6);
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			scrollToEndIndicator: () => "\x1b[7m ↓ Jump to end \x1b[27m",
		});
		const transcript = new ScrollView(
			new Text(Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0),
			{ follow: "end", primary: true },
		);
		tui.setLayoutRoot(
			new VStack([
				{ component: transcript, basis: 0, grow: 1, minSize: 1 },
				{ component: new Text("editor\nfooter", 0, 0), basis: "auto", minSize: 1 },
			]),
		);
		tui.start();
		await terminal.waitForRender();
		expect(!terminal.getViewport().some((line) => line.includes("Jump to end"))).toBeTruthy();

		terminal.sendInput("\x1b[<64;1;1M");
		await terminal.waitForRender();
		expect(transcript.isFollowingEnd).toBe(false);
		expect(terminal.getViewport()[3]).toBe("line 7  ↓ Jump to end         ");
		expect(terminal.getViewport()[4]?.trimEnd()).toBe("editor");

		// Pressing next to the label starts a selection instead of jumping.
		terminal.sendInput("\x1b[<0;2;4M");
		terminal.sendInput("\x1b[<0;2;4m");
		await terminal.waitForRender();
		expect(transcript.isFollowingEnd).toBe(false);

		terminal.sendInput("\x1b[<0;15;4M");
		terminal.sendInput("\x1b[<0;15;4m");
		await terminal.waitForRender();
		expect(transcript.isFollowingEnd).toBe(true);
		expect(terminal.getViewport().map((line) => line.trimEnd())).toStrictEqual([
			"line 5",
			"line 6",
			"line 7",
			"line 8",
			"editor",
			"footer",
		]);
		tui.stop();
	});

	it("leaves the scrollbar clickable when the jump-to-end indicator spans the transcript", async () => {
		const terminal = new VirtualTerminal(30, 6);
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			scrollToEndIndicator: () => "↓".repeat(30),
		});
		const transcript = new ScrollView(
			new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0),
			{ follow: "end", primary: true, scrollbar: "always" },
		);
		tui.setLayoutRoot(
			new VStack([
				{ component: transcript, basis: 0, grow: 1, minSize: 1 },
				{ component: new Text("editor\nfooter", 0, 0), basis: "auto", minSize: 1 },
			]),
		);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<64;1;1M");
		await terminal.waitForRender();
		expect(transcript.isFollowingEnd).toBe(false);

		// The indicator must not intercept a press on the scrollbar's last column.
		terminal.sendInput("\x1b[<0;30;4M");
		terminal.sendInput("\x1b[<0;30;4m");
		await terminal.waitForRender();
		expect(transcript.isFollowingEnd).toBe(false);
		tui.stop();
	});

	it("never shows the jump-to-end indicator for a primary scroll view without follow-end", async () => {
		const terminal = new VirtualTerminal(30, 3);
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			scrollToEndIndicator: () => " ↓ Jump to end ",
		});
		const transcript = new ScrollView(new Text("one\ntwo\nthree\nfour\nfive", 0, 0), { primary: true });
		tui.setLayoutRoot(transcript);
		tui.start();
		await terminal.waitForRender();

		expect(transcript.isFollowingEnd).toBe(false);
		expect(!terminal.getViewport().some((line) => line.includes("Jump to end"))).toBeTruthy();
		tui.stop();
	});

	it("keeps an explicit dock fixed while the transcript scrolls", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiAltScreen(terminal);
		const transcriptText = new Text(Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0);
		const transcript = new ScrollView(transcriptText, { follow: "end", primary: true });
		const dock = new VStack([new Text("editor", 0, 0), new Text("footer", 0, 0)]);
		tui.setLayoutRoot(
			new VStack([
				{ component: transcript, basis: 0, grow: 1, minSize: 1 },
				{ component: dock, basis: "auto", minSize: 1 },
			]),
		);
		tui.start();
		await terminal.waitForRender();

		expect(terminal.getViewport().map((line) => line.trimEnd())).toStrictEqual([
			"line 5",
			"line 6",
			"line 7",
			"line 8",
			"editor",
			"footer",
		]);

		// Wheel over the dock falls back to the primary transcript scroll view.
		terminal.sendInput("\x1b[<64;1;6M");
		await terminal.waitForRender();
		expect(terminal.getViewport().map((line) => line.trimEnd())).toStrictEqual([
			"line 4",
			"line 5",
			"line 6",
			"line 7",
			"editor",
			"footer",
		]);
		expect(transcript.isFollowingEnd).toBe(false);

		transcriptText.setText(Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n"));
		tui.requestRender();
		await terminal.waitForRender();
		expect(terminal.getViewport().map((line) => line.trimEnd())).toStrictEqual([
			"line 4",
			"line 5",
			"line 6",
			"line 7",
			"editor",
			"footer",
		]);

		tui.scrollToBottom();
		await terminal.waitForRender();
		expect(terminal.getViewport().map((line) => line.trimEnd())).toStrictEqual([
			"line 7",
			"line 8",
			"line 9",
			"line 10",
			"editor",
			"footer",
		]);
		tui.stop();
	});

	it("invalidates overlays with an explicit layout root", () => {
		const tui = new TuiAltScreen(new VirtualTerminal());
		const overlay = new Text("overlay", 0, 0);
		let invalidated = false;
		overlay.invalidate = () => {
			invalidated = true;
		};
		tui.setLayoutRoot(new Text("root", 0, 0));
		tui.showOverlay(overlay);

		tui.invalidate();

		expect(invalidated).toBe(true);
		tui.stop();
	});

	it("routes wheel input to the scroll view under the pointer", async () => {
		const terminal = new VirtualTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		const left = new ScrollView(new Text("a1\na2\na3\na4\na5\na6\na7", 0, 0), {
			follow: "end",
			primary: true,
		});
		const right = new ScrollView(new Text("b1\nb2\nb3\nb4\nb5\nb6\nb7", 0, 0), { follow: "end" });
		tui.setLayoutRoot(
			new HStack([
				{ component: left, basis: 10, shrink: 0 },
				{ component: right, basis: 10, shrink: 0 },
			]),
		);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<64;15;1M");
		await terminal.waitForRender();
		expect(left.scrollTop).toBe(3);
		expect(right.scrollTop).toBe(2);
		expect(terminal.getViewport().map((line) => line.trimEnd())).toStrictEqual([
			"a4        b3",
			"a5        b4",
			"a6        b5",
			"a7        b6",
		]);
		tui.stop();
	});

	it("scrolls without re-rendering components until content changes", async () => {
		const terminal = new VirtualTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		const text = new Text(Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0);
		let renders = 0;
		const counted = {
			render: (width: number) => {
				renders += 1;
				return text.render(width);
			},
			invalidate: () => text.invalidate(),
		};
		tui.setLayoutRoot(new ScrollView(counted, { follow: "end", primary: true }));
		tui.start();
		await terminal.waitForRender();
		const initialRenders = renders;

		terminal.sendInput("\x1b[<64;1;1M");
		await terminal.waitForRender();
		tui.scrollBy(-1);
		await terminal.waitForRender();
		expect(renders).toBe(initialRenders);
		expect(terminal.getViewport().map((line) => line.trimEnd())).toEqual(["line 5", "line 6", "line 7", "line 8"]);

		text.setText("changed");
		tui.requestRender();
		await terminal.waitForRender();
		expect(renders > initialRenders).toBe(true);
		expect(terminal.getViewport()[0]?.trimEnd()).toBe("changed");
		tui.stop();
	});

	it("scrolls faster while Alt is held during wheel input", async () => {
		const terminal = new VirtualTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		const text = new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0);
		tui.addChild(text);
		tui.start();
		await terminal.waitForRender();
		expect(tui.viewportTop).toBe(8);

		// Alt modifier sets bit 8 on the wheel button (72 = 64 + 8).
		terminal.sendInput("\x1b[<72;1;1M");
		await terminal.waitForRender();
		expect(tui.viewportTop).toBe(3);
		tui.stop();
	});

	it("does not vertically redispatch misses through horizontal layout containers", async () => {
		const terminal = new VirtualTerminal(20, 2);
		const tui = new TuiAltScreen(terminal);
		let selections = 0;
		const list = new SelectList(
			[
				{ value: "a", label: "A" },
				{ value: "b", label: "B" },
			],
			2,
			{
				selectedPrefix: (text) => text,
				selectedText: (text) => text,
				description: (text) => text,
				scrollInfo: (text) => text,
				noMatch: (text) => text,
			},
		);
		list.onSelect = () => {
			selections += 1;
		};
		tui.setLayoutRoot(
			new HStack([
				{ component: list, basis: 10 },
				{ component: new Text("plain", 0, 0), basis: 10 },
			]),
		);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;15;1M");
		terminal.sendInput("\x1b[<0;15;1m");
		await terminal.waitForRender();
		expect(selections).toBe(0);
		tui.stop();
	});

	it("uses button-motion tracking inside terminal multiplexers", () => {
		const environmentKeys = ["TMUX", "ZELLIJ", "STY", "TERM"] as const;
		const previousEnvironment = new Map(environmentKeys.map((key) => [key, process.env[key]]));
		try {
			for (const key of environmentKeys) delete process.env[key];
			process.env.TERM = "xterm-256color";
			const directTerminal = new RecordingTerminal();
			const directTui = new TuiAltScreen(directTerminal);
			directTui.start();
			const directWrites = directTerminal.events
				.filter((event): event is { type: "write"; data: string } => event.type === "write")
				.map((event) => event.data)
				.join("");
			expect(directWrites.includes("\x1b[?1003h")).toBeTruthy();
			directTui.stop();

			const multiplexers = [
				{ name: "tmux environment", environment: { TMUX: "/tmp/tmux/default,1,0" } },
				{ name: "tmux TERM", environment: { TERM: "tmux-256color" } },
				{ name: "Zellij environment", environment: { ZELLIJ: "0" } },
				{ name: "Screen environment", environment: { STY: "123.session" } },
				{ name: "Screen TERM", environment: { TERM: "screen-256color" } },
			];
			for (const { name, environment } of multiplexers) {
				for (const key of environmentKeys) delete process.env[key];
				for (const [key, value] of Object.entries(environment)) process.env[key] = value;
				const terminal = new RecordingTerminal();
				const tui = new TuiAltScreen(terminal);
				tui.start();
				const writes = terminal.events
					.filter((event): event is { type: "write"; data: string } => event.type === "write")
					.map((event) => event.data)
					.join("");
				expect(writes.includes("\x1b[?1002h"), `${name} should enable button-motion tracking`).toBeTruthy();
				expect(!writes.includes("\x1b[?1003h"), `${name} should not enable all-motion tracking`).toBeTruthy();
				expect(writes.includes("\x1b[?1006h"), `${name} should enable SGR mouse encoding`).toBeTruthy();
				tui.stop();
			}
		} finally {
			for (const key of environmentKeys) {
				const value = previousEnvironment.get(key);
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}
	});

	it("invokes the right-click paste handler only on Windows outside terminals that paste on right-click", () => {
		const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");
		const termProgram = process.env.TERM_PROGRAM;
		expect(platformDescriptor).toBeTruthy();
		const terminal = new VirtualTerminal();
		let pasteCount = 0;
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			onRightClickPaste: () => {
				pasteCount += 1;
			},
		});
		try {
			Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
			delete process.env.TERM_PROGRAM;
			tui.start();
			terminal.sendInput("\x1b[<2;1;1M");
			terminal.sendInput("\x1b[<2;1;1m");
			expect(pasteCount).toBe(1);

			process.env.TERM_PROGRAM = "vscode";
			terminal.sendInput("\x1b[<2;1;1M");
			expect(pasteCount).toBe(1);

			process.env.TERM_PROGRAM = "Tabby";
			terminal.sendInput("\x1b[<2;1;1M");
			expect(pasteCount).toBe(1);

			Object.defineProperty(process, "platform", { configurable: true, value: "linux" });
			delete process.env.TERM_PROGRAM;
			terminal.sendInput("\x1b[<2;1;1M");
			expect(pasteCount).toBe(1);
		} finally {
			tui.stop();
			Object.defineProperty(process, "platform", platformDescriptor);
			if (termProgram === undefined) delete process.env.TERM_PROGRAM;
			else process.env.TERM_PROGRAM = termProgram;
		}
	});

	it("reveals an auto scrollbar when the pointer enters its hidden track", async () => {
		const terminal = new RecordingTerminal(10, 5);
		const tui = new TuiAltScreen(terminal);
		const scrollView = new ScrollView(
			new Text(Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0),
			{ primary: true, scrollbar: "auto", scrollbarHideDelayMs: 20 },
		);
		tui.setLayoutRoot(scrollView);
		tui.start();
		await terminal.waitForRender();
		expect(scrollView.isScrollbarVisible).toBe(false);

		terminal.sendInput("\x1b[<35;10;3M");
		await terminal.waitForRender();
		expect(scrollView.isScrollbarVisible).toBe(true);
		expect(scrollView.isScrollbarActive).toBe(true);
		expect(terminal.getViewport().some((line) => /[│█]/.test(line))).toBeTruthy();

		terminal.sendInput("\x1b[<35;9;3M");
		await new Promise((resolve) => setTimeout(resolve, 40));
		await terminal.waitForRender();
		expect(scrollView.isScrollbarVisible).toBe(false);
		tui.stop();
	});

	it("jumps to a scrollbar track position and continues dragging from there", async () => {
		const terminal = new RecordingTerminal(10, 10);
		const tui = new TuiAltScreen(terminal);
		const scrollView = new ScrollView(
			new Text(Array.from({ length: 50 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0),
			{ primary: true, scrollbar: "always" },
		);
		tui.setLayoutRoot(scrollView);
		tui.start();
		await terminal.waitForRender();
		expect(scrollView.scrollTop).toBe(0);

		terminal.sendInput("\x1b[<0;10;6M");
		await terminal.waitForRender();
		expect(scrollView.scrollTop).toBe(20);

		terminal.sendInput("\x1b[<32;10;10M");
		await terminal.waitForRender();
		expect(scrollView.scrollTop).toBe(40);

		terminal.sendInput("\x1b[<0;10;10m");
		await terminal.waitForRender();
		expect(terminal.events.every((event) => event.type !== "write" || !event.data.includes("\x1b]52;c;"))).toBeTruthy();
		tui.stop();
	});

	it("applies runtime wheel line count updates", async () => {
		const terminal = new VirtualTerminal(20, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, { wheelScrollLines: 3 });
		const deltas: Array<number | undefined> = [];
		tui.addChild(
			new MouseRegion(new Text("wheel target", 0, 0), (event) => {
				if (event.type !== "wheel") return undefined;
				deltas.push(event.wheelDelta);
				return { handled: true };
			}),
		);
		tui.start();
		try {
			await terminal.waitForRender();
			terminal.sendInput("\x1b[<64;1;1M");
			tui.setWheelScrollLines(2);
			terminal.sendInput("\x1b[<65;1;1M");
			terminal.sendInput("\x1b[<72;1;1M");
			expect(deltas).toEqual([-3, 2, -10]);
		} finally {
			tui.stop();
		}
	});

	it("chains unused wheel delta to an outer scroll view", async () => {
		const terminal = new VirtualTerminal(20, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, { wheelScrollLines: 3 });
		const inner = new ScrollView(new Text("i1\ni2\ni3\ni4\ni5\ni6", 0, 0));
		const outer = new ScrollView(
			new VStack([{ component: inner, basis: 2 }, new Text("tail1\ntail2\ntail3\ntail4\ntail5", 0, 0)]),
			{ primary: true },
		);
		tui.setLayoutRoot(outer);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<65;1;1M");
		await terminal.waitForRender();
		expect(inner.scrollTop).toBe(3);
		expect(outer.scrollTop).toBe(0);

		terminal.sendInput("\x1b[<65;1;1M");
		await terminal.waitForRender();
		expect(inner.scrollTop).toBe(4);
		expect(outer.scrollTop).toBe(2);
		tui.stop();
	});

	it("supports configurable keyboard viewport navigation with four rows of page overlap", async () => {
		const terminal = new VirtualTerminal(20, 8);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[57421u");
		terminal.sendInput("\x1b[57421;1:3u");
		await terminal.waitForRender();
		expect(terminal.getViewport().map((line) => line.trimEnd())).toStrictEqual([
			"line 1",
			"line 2",
			"line 3",
			"line 4",
			"line 5",
			"line 6",
			"line 7",
			"line 8",
		]);

		terminal.sendInput("\x1b[57422u");
		terminal.sendInput("\x1b[57422;1:3u");
		await terminal.waitForRender();
		expect(terminal.getViewport().map((line) => line.trimEnd())).toStrictEqual([
			"line 5",
			"line 6",
			"line 7",
			"line 8",
			"line 9",
			"line 10",
			"line 11",
			"line 12",
		]);

		terminal.sendInput("\x1bOH");
		await terminal.waitForRender();
		expect(terminal.getViewport().map((line) => line.trimEnd())).toStrictEqual([
			"line 1",
			"line 2",
			"line 3",
			"line 4",
			"line 5",
			"line 6",
			"line 7",
			"line 8",
		]);

		terminal.sendInput("\x1bOF");
		await terminal.waitForRender();
		expect(terminal.getViewport().map((line) => line.trimEnd())).toStrictEqual([
			"line 5",
			"line 6",
			"line 7",
			"line 8",
			"line 9",
			"line 10",
			"line 11",
			"line 12",
		]);

		tui.stop();
	});

	it("searches normalized rendered transcript text across rows", () => {
		expect(findAltScreenSearchMatches(["alpha QUICK", "brown fox"], "quick brown")).toStrictEqual([
			{
				segments: [
					{ row: 0, startCol: 6, endCol: 11 },
					{ row: 1, startCol: 0, endCol: 5 },
				],
			},
		]);
	});

	it("maps normalized ASCII and Unicode search matches back to rendered columns", () => {
		expect(findAltScreenSearchMatches(["\x1b[31mfoo  bar\x1b[0m", "A界🙂éZ"], "oo   bar\nA界🙂é")).toStrictEqual([
			{
				segments: [
					{ row: 0, startCol: 1, endCol: 3 },
					{ row: 0, startCol: 5, endCol: 8 },
					{ row: 1, startCol: 0, endCol: 6 },
				],
			},
		]);
	});

	it("reuses indexed transcript matches until the query or rendered lines change", () => {
		const index = new AltScreenSearchIndex();
		const initial = index.search(["alpha needle", "omega"], "needle");
		expect(initial.changed).toBe(true);
		expect(initial.matches.length).toBe(1);

		const cached = index.search(["alpha needle", "omega"], "needle");
		expect(cached.changed).toBe(false);
		expect(cached.matches).toBe(initial.matches);

		const changedQuery = index.search(["alpha needle", "omega"], "omega");
		expect(changedQuery.changed).toBe(true);
		expect(changedQuery.matches).not.toBe(initial.matches);
		expect(changedQuery.matches[0]?.segments).toStrictEqual([{ row: 1, startCol: 0, endCol: 5 }]);

		const changedLines = index.search(["alpha needle", "no match"], "omega");
		expect(changedLines.changed).toBe(true);
		expect(changedLines.matches).toStrictEqual([]);
	});

	it("renders transcript search with a muted placeholder and right-aligned controls", () => {
		const component = new AltScreenSearchComponent(() => {});
		const rendered = component.render(48);
		const lines = rendered.map((line) => stripTerminalSequences(line));

		expect(lines.length).toBe(3);
		expect(lines.every((line) => visibleWidth(line) === 48)).toBeTruthy();
		expect(String(lines[0] ?? "")).toMatch(/^┌─+┐$/);
		expect(String(lines[1] ?? "")).toMatch(/^│ Find in transcript +│$/);
		expect(rendered[1]?.includes("\x1b[2m")).toBeTruthy();
		expect(String(lines[2] ?? "")).toMatch(/^└─+ ↑ Previous · ↓ Next ─┘$/);
		const controls = lines[2] ?? "";
		expect(component.getNavigationDirectionAt(2, controls.indexOf("↑"))).toBe(-1);
		expect(component.getNavigationDirectionAt(2, controls.indexOf("Previous") + 4)).toBe(-1);
		expect(component.getNavigationDirectionAt(2, controls.indexOf("·"))).toBe(undefined);
		expect(component.getNavigationDirectionAt(2, controls.indexOf("↓"))).toBe(1);
		expect(component.getNavigationDirectionAt(2, controls.indexOf("Next") + 2)).toBe(1);

		component.handleInput("n");
		component.setResult(0, 2);
		const populatedRender = component.render(48);
		const populated = populatedRender.map((line) => stripTerminalSequences(line));
		expect(populated[1]?.includes("n")).toBeTruthy();
		expect(populated[1]?.includes("1/2")).toBeTruthy();
		expect(populatedRender[1]?.includes("\x1b[2m 1/2 \x1b[22m")).toBeTruthy();
		expect(!populated.some((line) => line.includes("Find in transcript"))).toBeTruthy();
	});

	it("formats custom search controls, handles narrow fallback, and suppresses whitespace no-matches", () => {
		const originalKeybindings = getKeybindings();
		const changes: string[] = [];
		const component = new AltScreenSearchComponent((query) => changes.push(query));
		try {
			const narrow = component.render(20).map((line) => stripTerminalSequences(line));
			const narrowControls = narrow[2] ?? "";
			expect(narrowControls).toMatch(/^└─+ ↑ ↓ ─┘$/);
			expect(component.getNavigationDirectionAt(2, narrowControls.indexOf("↑"))).toBe(-1);
			expect(component.getNavigationDirectionAt(2, narrowControls.indexOf("↑") + 1)).toBe(undefined);
			expect(component.getNavigationDirectionAt(2, narrowControls.indexOf("↓"))).toBe(1);

			setKeybindings(
				new KeybindingsManager(TUI_KEYBINDINGS, {
					"tui.altScreen.searchPrevious": ["shift+enter", "ctrl+shift+g"],
					"tui.altScreen.searchNext": ["enter", "ctrl+g"],
				}),
			);
			const keyNameLines = component.render(48).map((line) => stripTerminalSequences(line));
			const keyNameControls = keyNameLines[2] ?? "";
			expect(keyNameControls).toMatch(/^└─+ ↑ Shift\+Enter · ↓ Enter ─┘$/);
			expect(component.getNavigationDirectionAt(2, keyNameControls.indexOf("Shift+Enter") + 5)).toBe(-1);
			expect(component.getNavigationDirectionAt(2, keyNameControls.lastIndexOf("Enter") + 2)).toBe(1);

			setKeybindings(
				new KeybindingsManager(TUI_KEYBINDINGS, {
					"tui.altScreen.searchPrevious": "down",
					"tui.altScreen.searchNext": "up",
				}),
			);
			const reversedLines = component.render(48).map((line) => stripTerminalSequences(line));
			expect(reversedLines[2] ?? "").toMatch(/^└─+ ↑ Down · ↓ Up ─┘$/);

			component.setQuery("   ");
			component.setResult(-1, 0);
			expect(changes).toStrictEqual([]);
			const whitespaceLines = component.render(48).map((line) => stripTerminalSequences(line));
			expect(!whitespaceLines.some((line) => line.includes("No matches"))).toBeTruthy();

			component.setQuery("missing");
			component.setResult(-1, 0);
			const missingLines = component.render(48).map((line) => stripTerminalSequences(line));
			expect(missingLines.some((line) => line.includes("No matches"))).toBeTruthy();
		} finally {
			setKeybindings(originalKeybindings);
		}
	});

	it("toggles transcript search with Ctrl+F or Ctrl+Shift+F and navigates with Up/Down by default", async () => {
		const terminal = new VirtualTerminal(100, 6);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text("needle one\nmiddle\nneedle two\nend", 0, 0));
		tui.start();
		try {
			await terminal.waitForRender();

			terminal.sendInput("\x06");
			terminal.sendInput("needle");
			await terminal.waitForRender();
			expect(terminal.getViewport().some((line) => line.includes("1/2"))).toBeTruthy();
			expect(terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next"))).toBeTruthy();

			terminal.sendInput("\x1b[B");
			await terminal.waitForRender();
			expect(terminal.getViewport().some((line) => line.includes("2/2"))).toBeTruthy();

			terminal.sendInput("\x1b[A");
			await terminal.waitForRender();
			expect(terminal.getViewport().some((line) => line.includes("1/2"))).toBeTruthy();

			terminal.sendInput("\x06");
			await terminal.waitForRender();
			expect(!terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next"))).toBeTruthy();

			terminal.sendInput("\x1b[102;6u");
			await terminal.waitForRender();
			expect(terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next"))).toBeTruthy();

			terminal.sendInput("\x1b[102;6u");
			await terminal.waitForRender();
			expect(!terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next"))).toBeTruthy();
		} finally {
			tui.stop();
		}
	});

	it("opens search empty or prefilled with cursor at end via openSearch", async () => {
		const terminal = new VirtualTerminal(80, 6);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(
			new Text(
				[
					"line 1",
					"line 2 needl short",
					"line 3",
					"line 4",
					"line 5 needle one",
					"line 6",
					"line 7",
					"line 8",
					"line 9",
					"line 10 needle two",
					"line 11",
					"line 12",
				].join("\n"),
				0,
				0,
			),
		);
		tui.start();
		try {
			await terminal.waitForRender();

			tui.openSearch();
			await terminal.waitForRender();
			expect(terminal.getViewport().some((line) => line.includes("Find in transcript"))).toBeTruthy();

			terminal.sendInput("\x1b");
			await terminal.waitForRender();
			expect(!terminal.getViewport().some((line) => line.includes("Find in transcript"))).toBeTruthy();

			tui.openSearch("needle");
			await terminal.waitForRender();
			expect(
				terminal.getViewport().some((line) => line.includes("needle") && line.includes("2/2")),
			).toBeTruthy();

			terminal.sendInput("\x7f");
			await terminal.waitForRender();
			expect(
				terminal.getViewport().some((line) => line.includes("needl ") && line.includes("3/3")),
			).toBeTruthy();
		} finally {
			tui.stop();
		}
	});

	it("navigates transcript search with hoverable arrow buttons and toggles it with its shortcut", async () => {
		const terminal = new RecordingTerminal(120, 6);
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			searchNavigationButtonStyle: (text, hovered) => `${hovered ? "\x1b[45m" : "\x1b[44m"}${text}\x1b[49m`,
		});
		tui.addChild(new Text("needle one\nmiddle\nneedle two\nend", 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[102;6u");
		terminal.sendInput("needle");
		await terminal.waitForRender();
		let viewport = terminal.getViewport();
		expect(viewport.some((line) => line.includes("1/2"))).toBeTruthy();
		expect(viewport.some((line) => line.includes("↑ Previous · ↓ Next"))).toBeTruthy();

		let arrowRow = viewport.findIndex((line) => line.includes("↑") && line.includes("↓"));
		let arrowColumn = viewport[arrowRow]?.lastIndexOf("Next") ?? -1;
		expect(arrowRow >= 0 && arrowColumn >= 0).toBeTruthy();
		const hoverEventCount = terminal.events.length;
		terminal.sendInput(`\x1b[<35;${arrowColumn + 1};${arrowRow + 1}M`);
		await terminal.waitForRender();
		expect(
			terminal.events
				.slice(hoverEventCount)
				.some((event) => event.type === "write" && event.data.includes("\x1b[45m↓ Next\x1b[49m")),
		).toBeTruthy();
		terminal.sendInput(`\x1b[<0;${arrowColumn + 1};${arrowRow + 1}M`);
		await terminal.waitForRender();
		viewport = terminal.getViewport();
		expect(viewport.some((line) => line.includes("2/2"))).toBeTruthy();
		expect(viewport.some((line) => line.includes("↑ Previous · ↓ Next"))).toBeTruthy();

		arrowRow = viewport.findIndex((line) => line.includes("↑") && line.includes("↓"));
		arrowColumn = (viewport[arrowRow]?.indexOf("Previous") ?? -3) + 3;
		expect(arrowRow >= 0 && arrowColumn >= 0).toBeTruthy();
		terminal.sendInput(`\x1b[<0;${arrowColumn + 1};${arrowRow + 1}M`);
		await terminal.waitForRender();
		expect(terminal.getViewport().some((line) => line.includes("1/2"))).toBeTruthy();
		expect(terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next"))).toBeTruthy();

		terminal.sendInput("\x1b[102;6u");
		await terminal.waitForRender();
		expect(!terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next"))).toBeTruthy();
		tui.stop();
	});

	it("refocuses, replaces, recenters same queries, and sanitizes multiline queries in openSearch", async () => {
		const terminal = new RecordingTerminal(80, 6);
		const tui = new TuiAltScreen(terminal);
		const transcript = new ScrollView(
			new Text(
				[
					"line 1",
					"line 2 needle one",
					"line 3 alpha target",
					"line 4",
					"line 5",
					"line 6",
					"quick",
					"brown",
					"fox end",
					"line 10",
					"line 11",
					"line 12",
					"line 13 needle two",
					"line 14",
					"line 15",
				].join("\n"),
				0,
				0,
			),
			{ follow: "end", primary: true },
		);
		const editorInputs: string[] = [];
		const editor = {
			focused: false,
			render: () => ["editor"],
			invalidate: () => {},
			handleInput: (data: string) => editorInputs.push(data),
		};
		tui.setLayoutRoot(
			new VStack([
				{ component: transcript, basis: 0, grow: 1, minSize: 1 },
				{ component: editor, basis: 1, shrink: 0 },
			]),
		);
		tui.setFocus(editor);
		tui.start();
		try {
			await terminal.waitForRender();

			tui.openSearch("needle");
			await terminal.waitForRender();
			expect(
				terminal.getViewport().some((line) => line.includes("needle") && line.includes("2/2")),
			).toBeTruthy();

			tui.setFocus(null);
			tui.setFocus(editor);
			terminal.sendInput("z");
			expect(editorInputs).toStrictEqual(["z"]);

			tui.openSearch();
			await terminal.waitForRender();
			expect(tui.getFocusedComponent()).not.toBe(editor);
			expect(
				terminal.getViewport().some((line) => line.includes("needle") && line.includes("2/2")),
			).toBeTruthy();
			terminal.sendInput("\x07");
			await terminal.waitForRender();
			expect(editorInputs).toStrictEqual(["z"]);
			expect(terminal.getViewport().some((line) => line.includes("1/2"))).toBeTruthy();
			terminal.sendInput("\x1b[103;6u");
			await terminal.waitForRender();
			expect(terminal.getViewport().some((line) => line.includes("2/2"))).toBeTruthy();

			tui.scrollToTop();
			await terminal.waitForRender();
			expect(transcript.scrollTop).toBe(0);
			expect(terminal.getViewport().some((line) => line.includes("2/2"))).toBeTruthy();

			const sameQueryEventCount = terminal.events.length;
			tui.openSearch("needle");
			await terminal.waitForRender();
			expect(terminal.getViewport().some((line) => line.includes("1/2"))).toBeTruthy();
			expect(terminal.getViewport().some((line) => line.includes("line 2 needle one"))).toBeTruthy();
			expect(
				terminal.events
					.slice(sameQueryEventCount)
					.every((event) => event.type !== "write" || !event.data.includes("No matches")),
			).toBeTruthy();

			tui.openSearch("alpha");
			await terminal.waitForRender();
			expect(
				terminal.getViewport().some((line) => line.includes("alpha") && line.includes("1/1")),
			).toBeTruthy();
			expect(terminal.getViewport().some((line) => line.includes("line 3 alpha target"))).toBeTruthy();

			tui.scrollToBottom();
			await terminal.waitForRender();
			expect(!terminal.getViewport().some((line) => line.includes("line 3 alpha target"))).toBeTruthy();

			const recenterEventCount = terminal.events.length;
			tui.openSearch("alpha");
			await terminal.waitForRender();
			expect(
				terminal.getViewport().some((line) => line.includes("alpha") && line.includes("1/1")),
			).toBeTruthy();
			expect(terminal.getViewport().some((line) => line.includes("line 3 alpha target"))).toBeTruthy();
			expect(
				terminal.events
					.slice(recenterEventCount)
					.every((event) => event.type !== "write" || !event.data.includes("No matches")),
			).toBeTruthy();

			tui.openSearch("quick\r\nbrown\nfox\tend");
			await terminal.waitForRender();
			expect(
				terminal.getViewport().some((line) => line.includes("quick brown fox end") && line.includes("1/1")),
			).toBeTruthy();
		} finally {
			tui.stop();
		}
	});

	it("defers search shortcut and ignores openSearch when layoutRoot has no scroll view, but keeps search for short scrollable layouts", async () => {
		const terminal = new VirtualTerminal(60, 8);
		const tui = new TuiAltScreen(terminal);
		const takeover = new InputOverlay();
		tui.setLayoutRoot(takeover);
		tui.setFocus(takeover);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x06");
		await terminal.waitForRender();
		expect(takeover.inputs).toStrictEqual(["\x06"]);
		expect(!terminal.getViewport().some((line) => line.includes("Find in transcript"))).toBeTruthy();

		tui.openSearch("alpha");
		await terminal.waitForRender();
		expect(!terminal.getViewport().some((line) => line.includes("Find in transcript"))).toBeTruthy();
		expect(!terminal.getViewport().some((line) => line.includes("No matches"))).toBeTruthy();

		const shortScrollView = new ScrollView(new Text("short alpha line", 0, 0), { primary: true });
		tui.setLayoutRoot(new VStack([{ component: shortScrollView, basis: 0, grow: 1 }]));
		await terminal.waitForRender();
		expect(shortScrollView.canScroll).toBe(false);

		terminal.sendInput("\x06");
		await terminal.waitForRender();
		expect(terminal.getViewport().some((line) => line.includes("Find in transcript"))).toBeTruthy();
		tui.stop();
	});

	it("opens and closes search with Kitty Ctrl+F when Caps Lock is active", async () => {
		const terminal = new VirtualTerminal(60, 8);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text("alpha\nbeta", 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[70;69u");
		await terminal.waitForRender();
		expect(terminal.getViewport().some((line) => line.includes("Find in transcript"))).toBeTruthy();

		terminal.sendInput("\x1b[70;69u");
		await terminal.waitForRender();
		expect(!terminal.getViewport().some((line) => line.includes("Find in transcript"))).toBeTruthy();
		tui.stop();
	});

	it("does not treat transcript box drawing as search navigation buttons", async () => {
		const terminal = new VirtualTerminal(80, 10);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(
			new Text(
				[
					"needle one",
					"middle",
					"needle two",
					"filler",
					"┌────────────────────────────────────────┐",
					"│ box                                    │",
					"└────────────────────────────────────────┘",
					"end",
				].join("\n"),
				0,
				0,
			),
		);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[102;6u");
		terminal.sendInput("needle");
		await terminal.waitForRender();
		let viewport = terminal.getViewport();
		expect(viewport.some((line) => line.includes("1/2"))).toBeTruthy();
		expect(!viewport.some((line) => line.includes("2/2"))).toBeTruthy();

		const boxBottomRow = viewport.findIndex((line) => line.startsWith("└"));
		expect(boxBottomRow >= 0).toBeTruthy();
		terminal.sendInput(`\x1b[<0;24;${boxBottomRow + 1}M`);
		await terminal.waitForRender();

		viewport = terminal.getViewport();
		expect(viewport.some((line) => line.includes("1/2"))).toBeTruthy();
		expect(!viewport.some((line) => line.includes("2/2"))).toBeTruthy();
		tui.stop();
	});

	it("uses configured styles for current and non-current search matches", async () => {
		const terminal = new RecordingTerminal(60, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			searchMatchStyle: (text) => `\x1b[41m${text}\x1b[49m`,
			searchCurrentMatchStyle: (text) => `\x1b[42m${text}\x1b[49m`,
		});
		tui.addChild(new Text("needle first\nmiddle\nneedle second\nend", 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[102;6u");
		terminal.sendInput("needle");
		await terminal.waitForRender();

		expect(
			terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b[42mneedle\x1b[49m")),
		).toBeTruthy();
		expect(
			terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b[41mneedle\x1b[49m")),
		).toBeTruthy();
		tui.stop();
	});

	it("keeps search matches current across view-only scroll frames and content changes", async () => {
		const terminal = new RecordingTerminal(60, 8);
		const tui = new TuiAltScreen(terminal);
		const lines = Array.from({ length: 12 }, (_, index) => (index === 4 ? "line 5 needle one" : `line ${index + 1}`));
		const transcriptText = new Text(lines.join("\n"), 0, 0);
		const transcript = new ScrollView(transcriptText, { follow: "end", primary: true });
		tui.setLayoutRoot(transcript);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[102;6u");
		terminal.sendInput("needle");
		await terminal.waitForRender();
		expect(terminal.getViewport().some((line) => line.includes("1/1"))).toBe(true);

		for (let index = 0; index < 3; index++) terminal.sendInput("\x1b[<65;1;4M");
		await terminal.waitForRender();
		const scrolledTop = transcript.scrollTop;
		expect(scrolledTop > 0).toBe(true);

		lines[10] = "line 11 needle two";
		transcriptText.setText(lines.join("\n"));
		tui.requestRender();
		await terminal.waitForRender();
		expect(terminal.getViewport().some((line) => line.includes("1/2"))).toBe(true);

		terminal.sendInput("\x1b[103;6u");
		await terminal.waitForRender();
		expect(terminal.getViewport().some((line) => line.includes("2/2"))).toBe(true);
		expect(terminal.getViewport().some((line) => line.includes("line 11 needle two"))).toBe(true);
		tui.stop();
	});

	it("searches the transcript with Ctrl+Shift+F and restores editor focus on close", async () => {
		const terminal = new RecordingTerminal(60, 8);
		const tui = new TuiAltScreen(terminal);
		const transcriptText = new Text(
			Array.from({ length: 12 }, (_, index) => {
				if (index === 4) return "line 5 needle one";
				if (index === 9) return "line 10 needle two";
				return `line ${index + 1}`;
			}).join("\n"),
			0,
			0,
		);
		const transcript = new ScrollView(transcriptText, { follow: "end", primary: true });
		const editorInputs: string[] = [];
		const editor = {
			focused: false,
			render: () => ["editor"],
			invalidate: () => {},
			handleInput: (data: string) => editorInputs.push(data),
		};
		tui.setLayoutRoot(
			new VStack([
				{ component: transcript, basis: 0, grow: 1, minSize: 1 },
				{ component: editor, basis: 1, shrink: 0 },
			]),
		);
		tui.setFocus(editor);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[102;6u");
		terminal.sendInput("needle");
		await terminal.waitForRender();
		expect(transcript.isFollowingEnd).toBe(false);
		expect(terminal.getViewport().some((line) => line.includes("2/2"))).toBeTruthy();
		expect(terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next"))).toBeTruthy();
		expect(terminal.getViewport().some((line) => line.includes("line 10 needle two"))).toBeTruthy();
		expect(editorInputs).toStrictEqual([]);
		expect(
			terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b[1;7mneedle\x1b[22;27m")),
		).toBeTruthy();

		for (let index = 0; index < 6; index++) terminal.sendInput("\x1b[<64;1;4M");
		await terminal.waitForRender();
		expect(transcript.scrollTop).toBe(0);
		expect(terminal.getViewport().some((line) => line.includes("needle") && line.includes("2/2"))).toBeTruthy();

		terminal.sendInput("\x07");
		await terminal.waitForRender();
		expect(terminal.getViewport().some((line) => line.includes("1/2"))).toBeTruthy();
		expect(terminal.getViewport().some((line) => line.includes("line 5 needle one"))).toBeTruthy();

		terminal.sendInput("\x1b[103;6u");
		await terminal.waitForRender();
		expect(terminal.getViewport().some((line) => line.includes("2/2"))).toBeTruthy();
		expect(terminal.getViewport().some((line) => line.includes("line 10 needle two"))).toBeTruthy();

		terminal.sendInput("\x1b");
		terminal.sendInput("x");
		await terminal.waitForRender();
		expect(!terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next"))).toBeTruthy();
		expect(editorInputs).toStrictEqual(["x"]);

		tui.stop();
	});

	it("scrolls the transcript by half a page with custom bindings", async () => {
		const originalKeybindings = getKeybindings();
		const terminal = new VirtualTerminal(20, 10);
		const tui = new TuiAltScreen(terminal);
		setKeybindings(
			new KeybindingsManager(TUI_KEYBINDINGS, {
				"tui.altScreen.halfPageUp": "ctrl+u",
				"tui.altScreen.halfPageDown": "ctrl+d",
			}),
		);
		try {
			tui.addChild(new Text(Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
			tui.start();
			await terminal.waitForRender();
			expect(tui.viewportTop).toBe(20);

			terminal.sendInput("\x15");
			await terminal.waitForRender();
			expect(tui.viewportTop).toBe(15);

			terminal.sendInput("\x04");
			await terminal.waitForRender();
			expect(tui.viewportTop).toBe(20);
		} finally {
			tui.stop();
			setKeybindings(originalKeybindings);
		}
	});

	it("lets viewport navigation keys reach the focused component when nothing can scroll", async () => {
		const terminal = new VirtualTerminal(20, 10);
		const tui = new TuiAltScreen(terminal);
		// Content fits the viewport: the primary scroll view cannot scroll, so
		// navigation keys belong to the focused component (e.g. a full-screen
		// viewer mounted as the layout root with its own scrolling).
		const transcript = new ScrollView(new Text("fits", 0, 0), { follow: "end", primary: true });
		const editorInputs: string[] = [];
		const editor = {
			focused: false,
			render: () => ["editor"],
			invalidate: () => {},
			handleInput: (data: string) => editorInputs.push(data),
		};
		tui.setLayoutRoot(
			new VStack([
				{ component: transcript, basis: 0, grow: 1, minSize: 1 },
				{ component: editor, basis: 1, shrink: 0 },
			]),
		);
		tui.setFocus(editor);
		tui.start();
		await terminal.waitForRender();

		const inputs = ["\x1b[5~", "\x1b[6~", "\x1b[H", "\x1b[F"];
		for (const input of inputs) terminal.sendInput(input);
		await terminal.waitForRender();
		expect(transcript.scrollTop).toBe(0);
		expect(editorInputs).toStrictEqual(inputs);

		tui.stop();
	});

	it("lets a focused component that owns viewport keys keep them while the transcript scrolls", async () => {
		const terminal = new VirtualTerminal(20, 10);
		const tui = new TuiAltScreen(terminal);
		// Long enough that the primary scroll view can scroll: previously the
		// renderer consumed Home/End/PageUp/PageDown before the docked dialog
		// ever saw them.
		const transcript = new ScrollView(
			new Text(Array.from({ length: 100 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0),
			{
				follow: "end",
				primary: true,
			},
		);
		const pagerInputs: string[] = [];
		const pager = {
			ownsViewportKeys: true,
			render: () => ["pager"],
			invalidate: () => {},
			handleInput: (data: string) => pagerInputs.push(data),
		};
		tui.setLayoutRoot(
			new VStack([
				{ component: transcript, basis: 0, grow: 1, minSize: 1 },
				{ component: pager, basis: 1, shrink: 0 },
			]),
		);
		tui.setFocus(pager);
		tui.start();
		await terminal.waitForRender();
		const topBefore = tui.viewportTop;

		const inputs = ["\x1b[5~", "\x1b[6~", "\x1b[H", "\x1b[F"];
		for (const input of inputs) terminal.sendInput(input);
		await terminal.waitForRender();

		expect(pagerInputs).toStrictEqual(inputs);
		expect(tui.viewportTop).toBe(topBefore);

		tui.stop();
	});

	it("ignores the mouse gesture that refocuses the terminal and accepts the next deliberate click", async () => {
		setSystemTime(1_000);
		try {
			const terminal = new VirtualTerminal(20, 2);
			const tui = new TuiAltScreen(terminal, undefined, undefined, { refocusMouseGuardMs: 300 });
			let clicks = 0;
			tui.addChild(
				new MouseRegion(new Text("clickable", 0, 0), (event) => {
					if (event.type !== "click") return undefined;
					clicks += 1;
					return { handled: true };
				}),
			);
			tui.start();
			await terminal.waitForRender();

			terminal.sendInput("\x1b[O");
			terminal.sendInput("\x1b[I");
			terminal.sendInput("\x1b[<0;2;1M");
			terminal.sendInput("\x1b[<0;2;1m");
			expect(clicks).toBe(0);

			setSystemTime(1_300);
			terminal.sendInput("\x1b[<0;2;1M");
			terminal.sendInput("\x1b[<0;2;1m");
			expect(clicks).toBe(1);
			tui.stop();
		} finally {
			setSystemTime();
		}
	});

	it("keeps refocusing clicks enabled when the guard is not configured", async () => {
		const terminal = new VirtualTerminal(20, 2);
		const tui = new TuiAltScreen(terminal);
		let clicks = 0;
		tui.addChild(
			new MouseRegion(new Text("clickable", 0, 0), (event) => {
				if (event.type !== "click") return undefined;
				clicks += 1;
				return { handled: true };
			}),
		);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[O");
		terminal.sendInput("\x1b[I");
		terminal.sendInput("\x1b[<0;2;1M");
		terminal.sendInput("\x1b[<0;2;1m");
		expect(clicks).toBe(1);
		tui.stop();
	});

	it("keeps scrolling the viewport for a focused component that does not own the keys", async () => {
		const terminal = new VirtualTerminal(20, 10);
		const tui = new TuiAltScreen(terminal);
		const transcript = new ScrollView(
			new Text(Array.from({ length: 100 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0),
			{
				follow: "end",
				primary: true,
			},
		);
		const pillInputs: string[] = [];
		const pill = {
			render: () => ["pill"],
			invalidate: () => {},
			handleInput: (data: string) => pillInputs.push(data),
		};
		tui.setLayoutRoot(
			new VStack([
				{ component: transcript, basis: 0, grow: 1, minSize: 1 },
				{ component: pill, basis: 1, shrink: 0 },
			]),
		);
		tui.setFocus(pill);
		tui.start();
		await terminal.waitForRender();
		const topBefore = tui.viewportTop;

		terminal.sendInput("\x1b[5~");
		await terminal.waitForRender();

		expect(pillInputs).toStrictEqual([]);
		expect(tui.viewportTop < topBefore).toBeTruthy();

		tui.stop();
	});

	it("lets a focused reader keep the search hotkey and still opens it elsewhere", async () => {
		const terminal = new VirtualTerminal(40, 12);
		const tui = new TuiAltScreen(terminal);
		const transcript = new ScrollView(new Text("needle", 0, 0), { follow: "end", primary: true });
		const readerInputs: string[] = [];
		const reader = {
			ownsViewportKeys: true,
			ownsViewportSearchKey: true,
			render: () => ["reader"],
			invalidate: () => {},
			handleInput: (data: string) => readerInputs.push(data),
		};
		tui.setLayoutRoot(
			new VStack([
				{ component: transcript, basis: 0, grow: 1, minSize: 1 },
				{ component: reader, basis: 1, shrink: 0 },
			]),
		);
		tui.setFocus(reader);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[102;6u");
		await terminal.waitForRender();
		expect(!terminal.getViewport().some((line) => line.includes("Find in transcript"))).toBeTruthy();
		expect(readerInputs).toStrictEqual(["\x1b[102;6u"]);

		tui.stop();
	});

	it("still opens transcript search from a component that only owns the navigation keys", async () => {
		const terminal = new VirtualTerminal(40, 12);
		const tui = new TuiAltScreen(terminal);
		const transcript = new ScrollView(new Text("needle", 0, 0), { follow: "end", primary: true });
		const editor = {
			ownsViewportKeys: true,
			render: () => ["editor"],
			invalidate: () => {},
			handleInput: () => {},
		};
		tui.setLayoutRoot(
			new VStack([
				{ component: transcript, basis: 0, grow: 1, minSize: 1 },
				{ component: editor, basis: 1, shrink: 0 },
			]),
		);
		tui.setFocus(editor);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[102;6u");
		await terminal.waitForRender();
		expect(terminal.getViewport().some((line) => line.includes("Find in transcript"))).toBeTruthy();

		tui.stop();
	});

	it("lets focus reports reach app-level input listeners", async () => {
		const terminal = new VirtualTerminal(20, 10);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text("content", 0, 0));
		// App-level listeners install after the renderer's own viewport listener;
		// focus reports must still fan out to them (the main-screen path lets them
		// through, and notification/clipboard features depend on it).
		const seenByApp: string[] = [];
		tui.addInputListener((data) => {
			seenByApp.push(data);
			return undefined;
		});
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[O"); // FOCUS_OUT
		terminal.sendInput("\x1b[I"); // FOCUS_IN
		await terminal.waitForRender();
		expect(seenByApp).toStrictEqual(["\x1b[O", "\x1b[I"]);

		tui.stop();
	});

	it("scrolls the transcript by one line with custom bindings", async () => {
		const originalKeybindings = getKeybindings();
		const terminal = new VirtualTerminal(20, 10);
		const tui = new TuiAltScreen(terminal);
		setKeybindings(
			new KeybindingsManager(TUI_KEYBINDINGS, {
				"tui.altScreen.lineUp": "ctrl+y",
				"tui.altScreen.lineDown": "ctrl+e",
			}),
		);
		try {
			tui.addChild(new Text(Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
			tui.start();
			await terminal.waitForRender();
			expect(tui.viewportTop).toBe(20);

			terminal.sendInput("\x19");
			await terminal.waitForRender();
			expect(tui.viewportTop).toBe(19);

			terminal.sendInput("\x05");
			await terminal.waitForRender();
			expect(tui.viewportTop).toBe(20);
		} finally {
			tui.stop();
			setKeybindings(originalKeybindings);
		}
	});

	it("routes Ctrl-modified viewport navigation to the focused component", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiAltScreen(terminal);
		const transcript = new ScrollView(
			new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0),
			{ follow: "end", primary: true },
		);
		const editorInputs: string[] = [];
		const editor = {
			focused: false,
			render: () => ["editor"],
			invalidate: () => {},
			handleInput: (data: string) => editorInputs.push(data),
		};
		tui.setLayoutRoot(
			new VStack([
				{ component: transcript, basis: 0, grow: 1, minSize: 1 },
				{ component: editor, basis: 1, shrink: 0 },
			]),
		);
		tui.setFocus(editor);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1bOH");
		await terminal.waitForRender();
		expect(transcript.scrollTop).toBe(0);
		expect(editorInputs).toStrictEqual([]);

		const modifiedInputs = ["\x1b[1;5H", "\x1b[1;5F", "\x1b[5;5~", "\x1b[6;5~", "\x1b[57423;5u"];
		for (const input of modifiedInputs) terminal.sendInput(input);
		terminal.sendInput("\x1b[57423;5:3u");
		await terminal.waitForRender();
		expect(transcript.scrollTop).toBe(0);
		expect(editorInputs).toStrictEqual(modifiedInputs);

		terminal.sendInput("\x1b[6~");
		await terminal.waitForRender();
		expect(transcript.scrollTop).toBe(1);
		expect(editorInputs).toStrictEqual(modifiedInputs);

		tui.stop();
	});

	it("jumps between OSC 133 semantic prompt markers", async () => {
		const terminal = new VirtualTerminal(20, 3);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(
			new Text(
				[1, 2, 3, 4].flatMap((message) => [`${OSC133_ZONE_START}message ${message}`, "detail"]).join("\n"),
				0,
				0,
			),
		);
		tui.start();
		await terminal.waitForRender();
		expect(tui.viewportTop).toBe(5);

		terminal.sendInput("\x1b[57419;6u");
		terminal.sendInput("\x1b[57419;6:3u");
		await terminal.waitForRender();
		expect(tui.viewportTop).toBe(4);
		expect(terminal.getViewport()[0]?.trimEnd()).toBe("message 3");

		terminal.sendInput("\x1b[1;6A");
		await terminal.waitForRender();
		expect(tui.viewportTop).toBe(2);
		expect(terminal.getViewport()[0]?.trimEnd()).toBe("message 2");

		terminal.sendInput("\x1b[57420;6u");
		terminal.sendInput("\x1b[57420;6:3u");
		await terminal.waitForRender();
		expect(tui.viewportTop).toBe(4);
		expect(terminal.getViewport()[0]?.trimEnd()).toBe("message 3");

		terminal.sendInput("\x1b[1;6B");
		await terminal.waitForRender();
		expect(tui.viewportTop).toBe(5);
		expect(terminal.getViewport()[1]?.trimEnd()).toBe("message 4");
		expect(tui.isFollowingOutput).toBe(true);

		tui.stop();
	});

	it("does not emit Kitty graphics commands or OSC 133 zones in iTerm2", async () => {
		setCapabilities({ images: "iterm2", trueColor: true, hyperlinks: true });
		try {
			const terminal = new RecordingTerminal(20, 3);
			const tui = new TuiAltScreen(terminal);
			tui.addChild({
				render: () => ["\x1b]133;B\x07\x1b]133;C\x07\x1b]133;A\x07content"],
				invalidate: () => {},
			});
			tui.addChild(
				new Image(
					"AAAA",
					"image/png",
					{ fallbackColor: (value) => value },
					{ filename: "example.png" },
					{ widthPx: 10, heightPx: 10 },
				),
			);
			tui.start();
			await terminal.waitForRender();
			tui.stop();
			expect(terminal.events.every((event) => event.type !== "write" || !event.data.includes("\x1b_G"))).toBeTruthy();
			expect(
				terminal.events.every((event) => event.type !== "write" || !event.data.includes("\x1b]133;")),
			).toBeTruthy();
			expect(
				terminal.events.every((event) => event.type !== "write" || !event.data.includes("\x1b]1337;File=")),
			).toBeTruthy();
			expect(terminal.events.some((event) => event.type === "write" && event.data.includes("[Image:"))).toBeTruthy();
		} finally {
			resetCapabilitiesCache();
		}
	});

	it("clears stale iTerm2 image placements when they leave the viewport", async () => {
		setCapabilities({ images: "iterm2", trueColor: true, hyperlinks: true });
		try {
			const terminal = new RecordingTerminal(20, 3);
			const tui = new TuiAltScreen(terminal);
			const imageLine = "\x1b]1337;File=inline=1;width=2;height=auto:AAAA\x07";
			tui.addChild({
				render: () => [imageLine, "", "", "after", "more", "end"],
				invalidate: () => {},
			});
			tui.start();
			await terminal.waitForRender();
			tui.scrollToTop();
			await terminal.waitForRender();
			const eventCount = terminal.events.length;

			tui.scrollBy(1);
			await terminal.waitForRender();
			expect(
				terminal.events.slice(eventCount).some((event) => event.type === "write" && event.data.includes("\x1b[2J")),
			).toBeTruthy();
			tui.stop();
		} finally {
			resetCapabilitiesCache();
		}
	});

	it("crops a Kitty image whose first line is above the viewport", async () => {
		const terminal = new RecordingTerminal(20, 3);
		const tui = new TuiAltScreen(terminal);
		const imageId = 123;
		const imageLine = encodeKitty("AAAA", { columns: 2, rows: 3, imageId, moveCursor: false });
		registerKittyImageMetadata({ imageId, columns: 2, rows: 3, widthPx: 100, heightPx: 100 });
		tui.addChild({
			render: () => ["before", imageLine, "", "", "after", "end"],
			invalidate: () => {},
		});
		tui.start();
		await terminal.waitForRender();

		expect(tui.viewportTop).toBe(3);
		expect(
			terminal.events.some(
				(event) => event.type === "write" && event.data.includes("i=123") && event.data.includes("y=66,h=34,r=1"),
			),
		).toBeTruthy();

		tui.stop();
	});

	it("crops a Kitty image in a padded, colored box whose first line is above the viewport", async () => {
		const terminal = new RecordingTerminal(20, 3);
		const tui = new TuiAltScreen(terminal);
		const imageId = 11271;
		const imageLine = encodeKitty("AAAA", { columns: 2, rows: 3, imageId, moveCursor: false });
		registerKittyImageMetadata({ imageId, columns: 2, rows: 3, widthPx: 100, heightPx: 100 });
		const box = new Box({ padding: { left: 1, right: 1 } });
		box.addChild({
			render: () => [`\x1b[44m${imageLine}\x1b[49m`, "", ""],
			invalidate: () => {},
		});
		tui.addChild({ render: () => ["before"], invalidate: () => {} });
		tui.addChild(box);
		tui.addChild({ render: () => ["after", "end"], invalidate: () => {} });
		tui.start();
		await terminal.waitForRender();

		expect(tui.viewportTop).toBe(3);
		expect(
			terminal.events.some(
				(event) => event.type === "write" && event.data.includes("i=11271") && event.data.includes("y=66,h=34,r=1"),
			),
		).toBe(true);

		tui.stop();
	});

	it("crops a Kitty image whose placeholder rows contain text when its first line is above the viewport", async () => {
		const terminal = new RecordingTerminal(20, 3);
		const tui = new TuiAltScreen(terminal);
		const imageId = 11272;
		const imageLine = encodeKitty("AAAA", { columns: 2, rows: 3, imageId, moveCursor: false });
		registerKittyImageMetadata({ imageId, columns: 2, rows: 3, widthPx: 100, heightPx: 100 });
		tui.addChild({ render: () => ["before", imageLine, "   | side", "   | side"], invalidate: () => {} });
		tui.addChild({ render: () => ["after", "end"], invalidate: () => {} });
		tui.start();
		await terminal.waitForRender();

		expect(tui.viewportTop).toBe(3);
		expect(
			terminal.events.some(
				(event) => event.type === "write" && event.data.includes("i=11272") && event.data.includes("y=66,h=34,r=1"),
			),
		).toBe(true);

		tui.stop();
	});

	it("keeps uploaded Kitty images across a full redraw", async () => {
		let tui: TuiAltScreen | undefined;
		setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
		try {
			const terminal = new RecordingTerminal(20, 6);
			const imageId = 12010;
			const imageLine = encodeKitty("AAAA", { columns: 2, rows: 3, imageId, moveCursor: false });
			registerKittyImageMetadata({ imageId, columns: 2, rows: 3, widthPx: 100, heightPx: 100 });
			tui = new TuiAltScreen(terminal);
			tui.setLayoutRoot({ render: () => ["before", imageLine, "", "", "after"], invalidate: () => {} });
			tui.start();
			await terminal.waitForRender();
			const eventCount = terminal.events.length;

			terminal.resize(20, 8);
			await terminal.waitForRender();
			const redrawWrites = terminal.events
				.slice(eventCount)
				.filter((event): event is { type: "write"; data: string } => event.type === "write")
				.map((event) => event.data)
				.join("");
			expect(redrawWrites.includes("\x1b_Ga=p,q=2")).toBe(true);
			expect(redrawWrites.includes("\x1b_Ga=T")).toBe(false);
			expect(redrawWrites.includes("\x1b[2J")).toBe(false);
			expect(terminal.getViewport().some((line) => line.trimEnd() === "after")).toBe(true);
		} finally {
			tui?.stop();
			resetCapabilitiesCache();
		}
	});

	it("redraws Kitty images after writes to covered rows", async () => {
		// Regression test for #10319: in WezTerm, a scrollbar update below an unchanged image anchor erased its cells.
		let tui: TuiAltScreen | undefined;
		setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
		try {
			const terminal = new RecordingTerminal(20, 4);
			const imageId = 10319;
			const imageLine = encodeKitty("AAAA", { columns: 2, rows: 3, imageId, moveCursor: false });
			registerKittyImageMetadata({ imageId, columns: 2, rows: 3, widthPx: 100, heightPx: 100 });
			let coveredLine = "";
			tui = new TuiAltScreen(terminal);
			tui.setLayoutRoot({
				render: () => [imageLine, coveredLine, "", "after"],
				invalidate: () => {},
			});
			tui.start();
			await terminal.waitForRender();
			const eventCount = terminal.events.length;

			coveredLine = "changed";
			tui.requestRender();
			await terminal.waitForRender();
			const redrawWrites = terminal.events
				.slice(eventCount)
				.filter((event): event is { type: "write"; data: string } => event.type === "write")
				.map((event) => event.data)
				.join("");
			const placementIndex = redrawWrites.indexOf("\x1b_Ga=p,q=2");
			expect(redrawWrites.includes("\x1b_Ga=d,d=a,q=2\x1b\\")).toBe(true);
			expect(placementIndex > redrawWrites.indexOf("changed")).toBe(true);
			expect(redrawWrites.includes("\x1b_Ga=T")).toBe(false);
		} finally {
			tui?.stop();
			resetCapabilitiesCache();
		}
	});

	it("draws Kitty images after clearing the rows they cover", async () => {
		let tui: TuiAltScreen | undefined;
		setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
		try {
			const terminal = new RecordingTerminal(20, 5);
			const imageId = 11835;
			const imageLine = encodeKitty("AAAA", { columns: 2, rows: 3, imageId, moveCursor: false });
			registerKittyImageMetadata({ imageId, columns: 2, rows: 3, widthPx: 100, heightPx: 100 });
			tui = new TuiAltScreen(terminal);
			tui.setLayoutRoot({ render: () => ["before", imageLine, "", "", "after"], invalidate: () => {} });
			tui.start();
			await terminal.waitForRender();

			const writes = terminal.events
				.filter((event): event is { type: "write"; data: string } => event.type === "write")
				.map((event) => event.data)
				.join("");
			const transmitIndex = writes.indexOf("\x1b_Ga=T");
			expect(transmitIndex > writes.lastIndexOf("\x1b[4;1H\x1b[2K")).toBe(true);
			expect(transmitIndex > writes.indexOf("after")).toBe(true);
		} finally {
			tui?.stop();
			resetCapabilitiesCache();
		}
	});

	it("reuses moved Kitty images without dropping HStack siblings", async () => {
		setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
		try {
			const terminal = new RecordingTerminal(20, 6);
			const tui = new TuiAltScreen(terminal);
			const label = new Text("left", 0, 0);
			const image = new Image(
				"A".repeat(8192),
				"image/png",
				{ fallbackColor: (value) => value },
				{},
				{ widthPx: 100, heightPx: 100 },
			);
			const header = new Text("header", 0, 0);
			const row = new HStack([
				{ component: label, basis: 10 },
				{ component: image, basis: 10 },
			]);
			tui.setLayoutRoot(
				new VStack([
					{ component: header, basis: "auto" },
					{ component: row, basis: 4 },
				]),
			);
			tui.start();
			await terminal.waitForRender();
			expect(terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b_Ga=T"))).toBeTruthy();

			const eventCount = terminal.events.length;
			label.setText("changed");
			header.setText("header\nsecond");
			tui.requestRender();
			await terminal.waitForRender();
			const redrawWrites = terminal.events
				.slice(eventCount)
				.filter((event): event is { type: "write"; data: string } => event.type === "write")
				.map((event) => event.data)
				.join("");
			const placementIndex = redrawWrites.indexOf("\x1b_Ga=p,q=2");
			expect(redrawWrites.includes("\x1b_Ga=d,d=a,q=2\x1b\\")).toBeTruthy();
			expect(placementIndex > redrawWrites.indexOf("changed")).toBeTruthy();
			expect(!redrawWrites.includes("\x1b_Ga=T")).toBeTruthy();
			expect(
				redrawWrites.length < 2000,
				`expected placement-only redraw, got ${redrawWrites.length} bytes`,
			).toBeTruthy();
			expect(terminal.getViewport().some((line) => line.trimEnd() === "changed")).toBeTruthy();
			tui.stop();
		} finally {
			resetCapabilitiesCache();
		}
	});

	it("retains recently offscreen Kitty images for placement-only reuse", async () => {
		setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
		try {
			const terminal = new RecordingTerminal(20, 1);
			const tui = new TuiAltScreen(terminal);
			const imageId = 321;
			const imageLine = encodeKitty("AAAA", { columns: 2, rows: 1, imageId, moveCursor: false });
			registerKittyImageMetadata({ imageId, columns: 2, rows: 1, widthPx: 100, heightPx: 50 });
			tui.setLayoutRoot(
				new ScrollView(
					{
						render: () => [imageLine, "after"],
						invalidate: () => {},
					},
					{ primary: true },
				),
			);
			tui.start();
			await terminal.waitForRender();
			expect(terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b_Ga=T"))).toBeTruthy();

			const eventCount = terminal.events.length;
			tui.scrollBy(1);
			await terminal.waitForRender();
			tui.scrollBy(-1);
			await terminal.waitForRender();
			const reentryWrites = terminal.events
				.slice(eventCount)
				.filter((event): event is { type: "write"; data: string } => event.type === "write")
				.map((event) => event.data)
				.join("");
			expect(reentryWrites.includes("\x1b_Ga=p,q=2")).toBeTruthy();
			expect(!reentryWrites.includes("\x1b_Ga=T")).toBeTruthy();
			expect(!reentryWrites.includes(`\x1b_Ga=d,d=I,i=${imageId},q=2\x1b\\`)).toBeTruthy();
			tui.stop();
		} finally {
			resetCapabilitiesCache();
		}
	});

	it("evicts the least recently visible Kitty image when the cache is full", async () => {
		setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
		try {
			const terminal = new RecordingTerminal(20, 1);
			const tui = new TuiAltScreen(terminal);
			const firstImageId = 500;
			const imageLines = Array.from({ length: 18 }, (_, index) => {
				const imageId = firstImageId + index;
				registerKittyImageMetadata({ imageId, columns: 2, rows: 1, widthPx: 100, heightPx: 50 });
				return encodeKitty("AAAA", { columns: 2, rows: 1, imageId, moveCursor: false });
			});
			tui.setLayoutRoot(
				new ScrollView(
					{
						render: () => imageLines,
						invalidate: () => {},
					},
					{ primary: true },
				),
			);
			tui.start();
			await terminal.waitForRender();
			for (let index = 1; index < imageLines.length; index++) {
				tui.scrollBy(1);
				await terminal.waitForRender();
			}
			expect(
				terminal.events.some(
					(event) => event.type === "write" && event.data.includes(`\x1b_Ga=d,d=I,i=${firstImageId},q=2\x1b\\`),
				),
			).toBeTruthy();

			const eventCount = terminal.events.length;
			tui.scrollToTop();
			await terminal.waitForRender();
			const reentryWrites = terminal.events
				.slice(eventCount)
				.filter((event): event is { type: "write"; data: string } => event.type === "write")
				.map((event) => event.data)
				.join("");
			expect(reentryWrites.includes("\x1b_Ga=T")).toBeTruthy();
			tui.stop();
		} finally {
			resetCapabilitiesCache();
		}
	});

	it("evicts offscreen Kitty images when decoded raster memory exceeds the cache quota", async () => {
		setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
		try {
			const terminal = new RecordingTerminal(20, 1);
			const tui = new TuiAltScreen(terminal);
			const firstImageId = 600;
			const imageLines = Array.from({ length: 4 }, (_, index) => {
				const imageId = firstImageId + index;
				registerKittyImageMetadata({ imageId, columns: 2, rows: 1, widthPx: 3840, heightPx: 2160 });
				return encodeKitty("AAAA", { columns: 2, rows: 1, imageId, moveCursor: false });
			});
			tui.setLayoutRoot(
				new ScrollView(
					{
						render: () => imageLines,
						invalidate: () => {},
					},
					{ primary: true },
				),
			);
			tui.start();
			await terminal.waitForRender();
			for (let index = 1; index < imageLines.length; index++) {
				tui.scrollBy(1);
				await terminal.waitForRender();
			}
			expect(
				terminal.events.some(
					(event) => event.type === "write" && event.data.includes(`\x1b_Ga=d,d=I,i=${firstImageId},q=2\x1b\\`),
				),
			).toBeTruthy();
			tui.stop();
		} finally {
			resetCapabilitiesCache();
		}
	});

	it("opens an OSC 8 hyperlink with specific or generic release codes, but not on drag", async () => {
		const terminal = new RecordingTerminal(20, 3);
		const openedUrls: string[] = [];
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			openUrl: (url) => openedUrls.push(url),
		});
		const url = "https://example.com/path?q=1";
		const belUrl = "https://example.com/bel";
		const emojiUrl = "https://example.com/emoji";
		tui.addChild(
			new Text(`${hyperlink("link", url)}\n\x1b]8;;${belUrl}\x07link\x1b]8;;\x07\n${hyperlink("🙂", emojiUrl)}`, 0, 0),
		);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;2;1M");
		terminal.sendInput("\x1b[<3;2;1m");
		await terminal.waitForRender();
		expect(openedUrls).toStrictEqual([url]);

		terminal.sendInput("\x1b[<0;2;2M");
		terminal.sendInput("\x1b[<0;2;2m");
		await terminal.waitForRender();
		expect(openedUrls).toStrictEqual([url, belUrl]);

		terminal.sendInput("\x1b[<0;2;3M");
		terminal.sendInput("\x1b[<0;2;3m");
		await terminal.waitForRender();
		expect(openedUrls).toStrictEqual([url, belUrl, emojiUrl]);

		terminal.sendInput("\x1b[<0;2;1M");
		terminal.sendInput("\x1b[<32;4;1M");
		terminal.sendInput("\x1b[<0;4;1m");
		await terminal.waitForRender();
		expect(openedUrls).toStrictEqual([url, belUrl, emojiUrl]);

		tui.stop();
	});

	it("selects visible text with the mouse and copies it with OSC 52 after a generic release", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text("\x1b[1mal\x1b[0mpha\nbeta\ngamma\ndelta", 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<3;4;2m");
		await terminal.waitForRender();

		const expectedClipboardSequence = `\x1b]52;c;${Buffer.from("alpha\nbeta").toString("base64")}\x07`;
		const clipboardWrites = terminal.events.filter(
			(event) => event.type === "write" && event.data.includes("\x1b]52;c;"),
		);
		expect(
			clipboardWrites.some((event) => event.type === "write" && event.data.includes(expectedClipboardSequence)),
			JSON.stringify(clipboardWrites),
		).toBeTruthy();
		expect(terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b[7m"))).toBeTruthy();
		expect(
			terminal.events.some((event) => event.type === "write" && event.data.includes("al\x1b[0m\x1b[7mpha")),
			"selection inverse must be reapplied after a reset inside the selection",
		).toBeTruthy();
		expect(terminal.getViewport().some((line) => line.includes("Copied!"))).toBeTruthy();

		tui.stop();
	});

	it("uses an injected copySelection handler instead of OSC 52 and reports success", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const copied: string[] = [];
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			copySelection: async (text) => {
				copied.push(text);
				return true;
			},
		});
		tui.addChild(new Text("alpha\nbeta\ngamma\ndelta", 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();

		expect(copied).toStrictEqual(["alpha\nbeta"]);
		expect(
			terminal.events.every((event) => event.type !== "write" || !event.data.includes("\x1b]52;c;")),
			"must not emit OSC 52 when a copySelection handler is provided",
		).toBeTruthy();
		expect(terminal.getViewport().some((line) => line.includes("Copied!"))).toBeTruthy();

		tui.stop();
	});

	it("leaves selections visible without copying when copyOnSelect is disabled", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const copied: string[] = [];
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			copyOnSelect: false,
			copySelection: async (text) => {
				copied.push(text);
				return true;
			},
		});
		tui.addChild(new Text("alpha\nbeta\ngamma\ndelta", 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();

		expect(copied).toStrictEqual([]);
		expect(tui.hasActiveSelection()).toBe(true);
		expect(terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b[7m"))).toBeTruthy();
		expect(terminal.getViewport().every((line) => !line.includes("Copied!"))).toBeTruthy();

		tui.stop();
	});

	it("copies an active selection programmatically", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const copied: string[] = [];
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			copySelection: async (text) => {
				copied.push(text);
				return true;
			},
		});
		tui.addChild(new Text("alpha\nbeta\ngamma\ndelta", 0, 0));
		tui.start();
		await terminal.waitForRender();

		expect(tui.hasActiveSelection()).toBe(false);
		expect(await tui.copyActiveSelectionToClipboard()).toBe(false);

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();

		expect(copied).toStrictEqual(["alpha\nbeta"]);
		expect(tui.hasActiveSelection()).toBe(true);

		copied.length = 0;
		expect(await tui.copyActiveSelectionToClipboard()).toBe(true);
		await terminal.waitForRender();

		expect(copied).toStrictEqual(["alpha\nbeta"]);
		expect(terminal.getViewport().some((line) => line.includes("Copied!"))).toBeTruthy();

		tui.stop();
	});

	it("flashes an error when the injected copySelection handler fails", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			copySelection: async () => false,
		});
		tui.addChild(new Text("alpha\nbeta\ngamma\ndelta", 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();

		expect(terminal.getViewport().some((line) => line.includes("Copy failed"))).toBeTruthy();
		expect(
			terminal.events.every((event) => event.type !== "write" || !event.data.includes("\x1b]52;c;")),
			"must not emit OSC 52 when a copySelection handler is provided",
		).toBeTruthy();

		tui.stop();
	});

	it("flashes an error and never rejects when the injected copySelection handler throws", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			copySelection: async () => {
				throw new Error("clipboard unavailable");
			},
		});
		tui.addChild(new Text("alpha\nbeta\ngamma\ndelta", 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();

		expect(await tui.copyActiveSelectionToClipboard()).toBe(false);
		await terminal.waitForRender();
		expect(terminal.getViewport().some((line) => line.includes("Copy failed"))).toBeTruthy();

		// The copy-on-select release path is fire-and-forget: a rejecting handler must not
		// surface as an unhandled rejection.
		tui.setCopyOnSelect(true);
		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();
		await new Promise((resolve) => setTimeout(resolve, 10));
		await terminal.waitForRender();

		expect(terminal.getViewport().some((line) => line.includes("Copy failed"))).toBeTruthy();

		tui.stop();
	});

	it("does not append whitespace to double-click word highlighting", async () => {
		const terminal = new RecordingTerminal(20, 1);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text("foo  bar", 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<0;1;1m");
		terminal.sendInput("\x1b[<0;3;1M");
		await terminal.waitForRender();

		expect(terminal.events.some((event) => event.type === "write" && event.data.includes("foo\x1b[27m"))).toBeTruthy();
		tui.stop();
	});

	it("coalesces slash and hyphen separated segments for double-click word selection", async () => {
		for (const { line, needle } of [
			{ line: "extensions/starline/fixed-editor/compositor.ts", needle: "starline" },
			{ line: "earendil-works/pi-tui", needle: "works" },
			{ line: "~/.pi/agent/settings.json", needle: "agent" },
			{ line: "~\\Documents\\pi", needle: "Documents" },
			{ line: "foo+bar", needle: "bar" },
		]) {
			const copied: string[] = [];
			const terminal = new RecordingTerminal(80, 1);
			const tui = new TuiAltScreen(terminal, undefined, undefined, {
				copySelection: async (text) => {
					copied.push(text);
					return true;
				},
			});
			tui.addChild(new Text(line, 0, 0));
			tui.start();
			await terminal.waitForRender();

			const oneBasedClickColumn = line.indexOf(needle) + 1;
			terminal.sendInput(`\x1b[<0;${oneBasedClickColumn};1M`);
			terminal.sendInput(`\x1b[<0;${oneBasedClickColumn};1m`);
			terminal.sendInput(`\x1b[<0;${oneBasedClickColumn};1M`);
			terminal.sendInput(`\x1b[<0;${oneBasedClickColumn};1m`);
			await terminal.waitForRender();

			expect(copied).toStrictEqual([line]);
			tui.stop();
		}
	});

	it("highlights a complete whitespace segment during a word drag", async () => {
		const terminal = new RecordingTerminal(20, 1);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text("foo  bar", 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<0;1;1m");
		terminal.sendInput("\x1b[<0;2;1M");
		terminal.sendInput("\x1b[<32;4;1M");
		await terminal.waitForRender();

		expect(
			terminal.events.some((event) => event.type === "write" && event.data.includes("foo  \x1b[27m")),
		).toBeTruthy();
		tui.stop();
	});

	it("selects whole words on double click, extends word drags, and selects lines on triple click", async () => {
		const terminal = new RecordingTerminal(20, 2);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text("zero alpha beta\ngamma delta", 0, 0));
		tui.start();
		await terminal.waitForRender();

		// The second click lands on a different character in alpha.
		terminal.sendInput("\x1b[<0;6;1M");
		terminal.sendInput("\x1b[<0;6;1m");
		terminal.sendInput("\x1b[<0;10;1M");
		terminal.sendInput("\x1b[<0;10;1m");
		await terminal.waitForRender();
		const alpha = `\x1b]52;c;${Buffer.from("alpha").toString("base64")}\x07`;
		expect(terminal.events.some((event) => event.type === "write" && event.data.includes(alpha))).toBeTruthy();

		// A double-click drag includes each word touched, rather than partial words.
		terminal.sendInput("\x1b[<0;12;1M");
		terminal.sendInput("\x1b[<0;12;1m");
		terminal.sendInput("\x1b[<0;14;1M");
		terminal.sendInput("\x1b[<32;3;2M");
		terminal.sendInput("\x1b[<0;3;2m");
		await terminal.waitForRender();
		const words = `\x1b]52;c;${Buffer.from("beta\ngamma").toString("base64")}\x07`;
		expect(terminal.events.some((event) => event.type === "write" && event.data.includes(words))).toBeTruthy();

		terminal.sendInput("\x1b[<0;7;2M");
		terminal.sendInput("\x1b[<0;7;2m");
		terminal.sendInput("\x1b[<0;9;2M");
		terminal.sendInput("\x1b[<0;9;2m");
		terminal.sendInput("\x1b[<0;11;2M");
		terminal.sendInput("\x1b[<0;11;2m");
		await terminal.waitForRender();
		const line = `\x1b]52;c;${Buffer.from("gamma delta").toString("base64")}\x07`;
		expect(terminal.events.some((event) => event.type === "write" && event.data.includes(line))).toBeTruthy();

		tui.stop();
	});

	it("does not repaint idle or zero-width selections on focus loss", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text("alpha\nbeta\ngamma\ndelta", 0, 0));
		tui.start();
		await terminal.waitForRender();

		const writeCount = () => terminal.events.filter((event) => event.type === "write").length;
		const clipboardWriteCount = () =>
			terminal.events.filter((event) => event.type === "write" && event.data.includes("\x1b]52;c;")).length;

		const idleWriteCount = writeCount();
		terminal.sendInput("\x1b[O");
		terminal.sendInput("\x1b[I");
		await terminal.waitForRender();
		expect(writeCount()).toBe(idleWriteCount);

		// A completed click leaves a zero-width anchor, but later orphaned drag/release events must not extend it.
		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<0;1;1m");
		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();
		expect(clipboardWriteCount()).toBe(0);

		// Losing focus after a press without a drag cancels the press without repainting.
		terminal.sendInput("\x1b[<0;1;3M");
		await terminal.waitForRender();
		const pressedWriteCount = writeCount();
		terminal.sendInput("\x1b[O");
		terminal.sendInput("\x1b[I");
		await terminal.waitForRender();
		expect(writeCount()).toBe(pressedWriteCount);
		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();
		expect(clipboardWriteCount()).toBe(0);
		expect(terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b[?1004h"))).toBeTruthy();

		tui.stop();
		expect(terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b[?1004l"))).toBeTruthy();
	});

	it("clears an active visible selection on focus loss and ignores orphan events", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text("alpha\nbeta\ngamma\ndelta", 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;4;2M");
		await terminal.waitForRender();
		const focusLossEventCount = terminal.events.length;
		terminal.sendInput("\x1b[O");
		terminal.sendInput("\x1b[I");
		await terminal.waitForRender();
		const focusLossWrites = terminal.events
			.slice(focusLossEventCount)
			.filter((event): event is { type: "write"; data: string } => event.type === "write")
			.map((event) => event.data)
			.join("");
		expect(focusLossWrites.includes("alpha")).toBeTruthy();
		expect(focusLossWrites.includes("beta")).toBeTruthy();
		expect(!focusLossWrites.includes("\x1b[7m")).toBeTruthy();

		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();
		expect(terminal.events.every((event) => event.type !== "write" || !event.data.includes("\x1b]52;c;"))).toBeTruthy();
		tui.stop();
	});

	it("retains a completed visible selection across focus changes", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text("alpha\nbeta\ngamma\ndelta", 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();
		const completedWriteCount = terminal.events.filter((event) => event.type === "write").length;
		terminal.sendInput("\x1b[O");
		terminal.sendInput("\x1b[I");
		await terminal.waitForRender();
		expect(terminal.events.filter((event) => event.type === "write").length).toBe(completedWriteCount);

		const redrawEventCount = terminal.events.length;
		tui.renderNow(true);
		const redrawWrites = terminal.events
			.slice(redrawEventCount)
			.filter((event): event is { type: "write"; data: string } => event.type === "write")
			.map((event) => event.data)
			.join("");
		expect(redrawWrites.includes("alpha")).toBeTruthy();
		expect(redrawWrites.includes("beta")).toBeTruthy();
		expect(redrawWrites.includes("\x1b[7m")).toBeTruthy();
		tui.stop();
	});

	it("stacks flash messages and collapses them as they expire", async () => {
		const terminal = new VirtualTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text("one\ntwo\nthree\nfour", 0, 0));
		tui.start();
		await terminal.waitForRender();

		tui.flash("First", 80);
		tui.flash("Second", 500);
		await terminal.waitForRender();
		let viewport = terminal.getViewport();
		expect(viewport[0]?.endsWith(" First ")).toBeTruthy();
		expect(viewport[1]?.endsWith(" Second ")).toBeTruthy();

		await new Promise((resolve) => setTimeout(resolve, 100));
		await terminal.waitForRender();
		viewport = terminal.getViewport();
		expect(viewport[0]?.endsWith(" Second ")).toBeTruthy();
		expect(!viewport.some((line) => line.includes("First"))).toBeTruthy();

		tui.stop();
	});

	it("auto-scrolls and extends a drag selection held at the viewport edge", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text(Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		tui.start();
		await terminal.waitForRender();
		expect(tui.viewportTop).toBe(6);

		terminal.sendInput("\x1b[<0;1;3M");
		terminal.sendInput("\x1b[<32;1;1M");
		await new Promise((resolve) => setTimeout(resolve, 130));
		await terminal.waitForRender();

		const selectionTop = tui.viewportTop;
		expect(selectionTop < 6, `expected auto-scroll above row 6, got ${selectionTop}`).toBeTruthy();
		terminal.sendInput("\x1b[<0;1;1m");
		await terminal.waitForRender();

		const selectedLines = Array.from({ length: 8 - selectionTop }, (_, index) => `line ${selectionTop + index + 1}`);
		selectedLines.push("l");
		const expectedClipboardSequence = `\x1b]52;c;${Buffer.from(selectedLines.join("\n")).toString("base64")}\x07`;
		expect(
			terminal.events.some((event) => event.type === "write" && event.data.includes(expectedClipboardSequence)),
			JSON.stringify(terminal.events.filter((event) => event.type === "write" && event.data.includes("\x1b]52;c;"))),
		).toBeTruthy();
		tui.stop();
	});

	it("snaps mouse selection to CJK, emoji, and combining grapheme boundaries", async () => {
		const terminal = new RecordingTerminal(20, 2);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text("A界🙂éZ", 0, 0));
		tui.start();
		await terminal.waitForRender();

		const wideSelection = `\x1b]52;c;${Buffer.from("界🙂").toString("base64")}\x07`;
		terminal.sendInput("\x1b[<0;3;1M");
		terminal.sendInput("\x1b[<32;4;1M");
		terminal.sendInput("\x1b[<0;4;1m");
		await terminal.waitForRender();
		expect(terminal.events.filter((event) => event.type === "write" && event.data.includes(wideSelection)).length).toBe(
			1,
		);

		terminal.sendInput("\x1b[<0;5;1M");
		terminal.sendInput("\x1b[<32;2;1M");
		terminal.sendInput("\x1b[<0;2;1m");
		await terminal.waitForRender();
		expect(terminal.events.filter((event) => event.type === "write" && event.data.includes(wideSelection)).length).toBe(
			2,
		);

		const combiningSelection = `\x1b]52;c;${Buffer.from("éZ").toString("base64")}\x07`;
		terminal.sendInput("\x1b[<0;6;1M");
		terminal.sendInput("\x1b[<32;7;1M");
		terminal.sendInput("\x1b[<0;7;1m");
		await terminal.waitForRender();
		expect(
			terminal.events.some((event) => event.type === "write" && event.data.includes(combiningSelection)),
		).toBeTruthy();

		tui.stop();
	});

	it("ignores horizontal trackpad wheel events", async () => {
		const terminal = new VirtualTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text(Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<66;1;1M");
		terminal.sendInput("\x1b[<67;1;1M");
		await terminal.waitForRender();
		expect(tui.viewportTop).toBe(4);
		expect(terminal.getViewport().map((line) => line.trimEnd())).toStrictEqual([
			"line 5",
			"line 6",
			"line 7",
			"line 8",
		]);

		tui.stop();
	});

	it("dispatches clicks to nested mouse regions without breaking drag selection", async () => {
		const terminal = new RecordingTerminal(20, 2);
		const tui = new TuiAltScreen(terminal);
		let clicks = 0;
		tui.addChild(
			new MouseRegion(new Text("clickable\nselectable", 0, 0), (event) => {
				if (event.type !== "click") return undefined;
				clicks += 1;
				return { handled: true };
			}),
		);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;2;1M");
		terminal.sendInput("\x1b[<0;2;1m");
		await terminal.waitForRender();
		expect(clicks).toBe(1);

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();
		expect(clicks).toBe(1);
		expect(terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b]52;c;"))).toBeTruthy();
		tui.stop();
	});

	it("focuses and captures drag gestures for mouse-aware components", async () => {
		const terminal = new VirtualTerminal(20, 2);
		const tui = new TuiAltScreen(terminal);
		const events: string[] = [];
		const component = {
			render: () => ["control"],
			invalidate: () => {},
			handleMouse: (event: TuiMouseEvent) => {
				events.push(event.type);
				return event.type === "press" ? { handled: true, capture: true, focus: true } : { handled: true };
			},
		};
		tui.addChild(component);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;5;2M");
		terminal.sendInput("\x1b[<0;5;2m");
		await terminal.waitForRender();

		expect(events).toStrictEqual(["press", "drag", "release"]);
		expect(tui.getFocusedComponent()).toBe(component);
		tui.stop();
	});

	it("reports consecutive click counts to component-owned controls", async () => {
		const terminal = new VirtualTerminal(20, 1);
		const tui = new TuiAltScreen(terminal);
		const clickCounts: number[] = [];
		tui.addChild({
			render: () => ["control"],
			invalidate: () => {},
			handleMouse: (event) => {
				if (event.type === "press") return { handled: true };
				if (event.type === "click") {
					clickCounts.push(event.clickCount ?? 0);
					return { handled: true };
				}
				return undefined;
			},
		});
		tui.start();
		await terminal.waitForRender();

		for (let count = 0; count < 3; count++) {
			terminal.sendInput("\x1b[<0;1;1M");
			terminal.sendInput("\x1b[<0;1;1m");
		}
		await terminal.waitForRender();
		expect(clickCounts).toStrictEqual([1, 2, 3]);
		tui.stop();
	});

	it("does not rerender for handled no-op pointer motion", async () => {
		const terminal = new RecordingTerminal(20, 2);
		const tui = new TuiAltScreen(terminal);
		let renderCount = 0;
		tui.addChild({
			render: () => {
				renderCount += 1;
				return ["hover target"];
			},
			invalidate: () => {},
			handleMouse: (event) => (event.type === "move" ? { handled: true } : undefined),
		});
		tui.start();
		await terminal.waitForRender();
		const renderedBeforeMotion = renderCount;
		const writesBeforeMotion = terminal.events.filter((event) => event.type === "write").length;

		terminal.sendInput("\x1b[<35;1;1M");
		await terminal.waitForRender();
		expect(renderCount).toBe(renderedBeforeMotion);
		expect(terminal.events.filter((event) => event.type === "write").length).toBe(writesBeforeMotion);
		tui.stop();
	});

	it("lets mouse-aware components consume wheel events before viewport scrolling", async () => {
		const terminal = new VirtualTerminal(20, 3);
		const tui = new TuiAltScreen(terminal);
		let wheelEvents = 0;
		tui.addChild(
			new MouseRegion(
				new Text(Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0),
				(event) => {
					if (event.type !== "wheel") return undefined;
					wheelEvents += 1;
					return { handled: true };
				},
			),
		);
		tui.start();
		await terminal.waitForRender();
		const viewportTop = tui.viewportTop;

		terminal.sendInput("\x1b[<64;1;1M");
		await terminal.waitForRender();
		expect(wheelEvents).toBe(1);
		expect(tui.viewportTop).toBe(viewportTop);
		tui.stop();
	});

	it("restores keyboard state before leaving alt mode and prints the full document", async () => {
		const terminal = new RecordingTerminal(20, 3);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text("first\nsecond\nthird\nfourth\nfifth\nsixth", 0, 0));
		tui.start();
		await terminal.waitForRender();
		tui.stop();

		const startIndex = terminal.events.findIndex((event) => event.type === "start");
		const altScreenEnterIndex = terminal.events.findIndex(
			(event) => event.type === "write" && event.data.includes("\x1b[?1049h"),
		);
		const stopIndex = terminal.events.findIndex((event) => event.type === "stop");
		const mouseDisableIndex = terminal.events.findIndex(
			(event) => event.type === "write" && event.data.includes("\x1b[?1006l"),
		);
		const mainScreenRestoreIndex = terminal.events.findIndex(
			(event) => event.type === "write" && event.data.includes("\x1b[?1049l"),
		);
		// The exit sequence is written on its own before the document replay,
		// so a render failure can never strand the terminal on the alt buffer.
		const documentReplayIndex = terminal.events.findIndex(
			(event, index) => index > mainScreenRestoreIndex && event.type === "write" && event.data.includes("first"),
		);
		expect(altScreenEnterIndex >= 0 && altScreenEnterIndex < startIndex).toBeTruthy();
		expect(mouseDisableIndex >= 0 && mouseDisableIndex < stopIndex).toBeTruthy();
		expect(mainScreenRestoreIndex > stopIndex).toBeTruthy();
		expect(documentReplayIndex > mainScreenRestoreIndex).toBeTruthy();

		const restoreEvent = terminal.events[mainScreenRestoreIndex];
		expect(restoreEvent?.type).toBe("write");
		if (restoreEvent?.type === "write") {
			expect(!restoreEvent.data.includes("first")).toBeTruthy();
		}
		const replayEvent = terminal.events[documentReplayIndex];
		expect(replayEvent?.type).toBe("write");
		if (replayEvent?.type === "write") {
			expect(replayEvent.data.includes("first")).toBeTruthy();
			expect(replayEvent.data.includes("second")).toBeTruthy();
			expect(replayEvent.data.includes("third")).toBeTruthy();
			expect(replayEvent.data.includes("fourth")).toBeTruthy();
			expect(replayEvent.data.includes("fifth")).toBeTruthy();
			expect(replayEvent.data.includes("sixth")).toBeTruthy();
			expect(replayEvent.data.indexOf("first") < replayEvent.data.indexOf("sixth")).toBeTruthy();
		}
	});

	it("gives wheel and viewport keys to a focused overlay", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		const overlay = new InputOverlay();
		tui.start();
		await terminal.waitForRender();
		const topBefore = tui.viewportTop;
		const handle = tui.showOverlay(overlay);
		await terminal.waitForRender();
		expect(overlay.focused).toBe(true);

		const wheel = "\x1b[<64;10;3M";
		const keys = ["\x1b[5~", "\x1b[6~", "\x1bOH", "\x1bOF", wheel];
		for (const key of keys) terminal.sendInput(key);
		await terminal.waitForRender();

		expect(overlay.inputs).toStrictEqual(keys);
		expect(tui.viewportTop).toBe(topBefore);

		handle.hide();
		await terminal.waitForRender();
		terminal.sendInput("\x1b[5~");
		await terminal.waitForRender();
		expect(tui.viewportTop < topBefore).toBeTruthy();
		tui.stop();
	});

	it("keeps viewport scrolling when an overlay is not focused", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiAltScreen(terminal);
		const editor = new InputOverlay();
		tui.addChild(new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		tui.setFocus(editor);
		tui.start();
		await terminal.waitForRender();
		const topBefore = tui.viewportTop;

		const hidden = tui.showOverlay(new InputOverlay());
		hidden.setHidden(true);
		const nonCapturing = new InputOverlay();
		tui.showOverlay(nonCapturing, { nonCapturing: true });
		const unfocused = new InputOverlay();
		const unfocusedHandle = tui.showOverlay(unfocused);
		unfocusedHandle.unfocus();
		await terminal.waitForRender();
		expect(nonCapturing.focused).toBe(false);
		expect(unfocused.focused).toBe(false);

		terminal.sendInput("\x1b[5~");
		terminal.sendInput("\x1b[<64;10;3M");
		await terminal.waitForRender();
		expect(tui.viewportTop < topBefore).toBeTruthy();
		expect(nonCapturing.inputs).toStrictEqual([]);
		expect(unfocused.inputs).toStrictEqual([]);
		tui.stop();
	});

	it("keeps viewport scrolling while transcript search is focused", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		tui.start();
		await terminal.waitForRender();
		const topBefore = tui.viewportTop;

		terminal.sendInput("\x1b[102;6u");
		await terminal.waitForRender();
		expect(terminal.getViewport().some((line) => line.includes("↑ ↓"))).toBeTruthy();

		terminal.sendInput("\x1b[5~");
		terminal.sendInput("\x1b[<64;1;4M");
		await terminal.waitForRender();
		expect(tui.viewportTop < topBefore).toBeTruthy();
		expect(terminal.getViewport().some((line) => line.includes("↑ ↓"))).toBeTruthy();
		tui.stop();
	});

	it("defers viewport keys to a focused list instead of scrolling the transcript (#7629)", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiAltScreen(terminal);
		const list = new SelectList(
			Array.from({ length: 12 }, (_, index) => ({ value: `item-${index}`, label: `item-${index}` })),
			3,
			{
				selectedPrefix: (text) => text,
				selectedText: (text) => text,
				description: (text) => text,
				scrollInfo: (text) => text,
				noMatch: (text) => text,
			},
		);
		tui.addChild(new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		tui.addChild(list);
		tui.setFocus(list);
		tui.start();
		await terminal.waitForRender();
		const topBefore = tui.viewportTop;

		terminal.sendInput("\x1b[6~"); // PageDown
		terminal.sendInput("\x1b[1;5H"); // Ctrl+Home
		await terminal.waitForRender();
		expect(list.getSelectedItem()?.value).toBe("item-3");
		expect(tui.viewportTop).toBe(topBefore);
		tui.stop();
	});

	it("gives viewport keys back to the transcript when editor autocomplete closes (#7629)", async () => {
		const terminal = new VirtualTerminal(40, 8);
		const tui = new TuiAltScreen(terminal);
		const editor = new Editor(tui, defaultEditorTheme);
		let submitted = "";
		editor.onSubmit = (text) => {
			submitted = text;
		};
		editor.setAutocompleteProvider({
			getSuggestions: async () => ({
				items: Array.from({ length: 12 }, (_, index) => ({
					value: `/command-${index}`,
					label: `command-${index}`,
				})),
				prefix: "/",
			}),
			applyCompletion: (lines, cursorLine, _cursorCol, item) => ({
				lines: lines.map((line, index) => (index === cursorLine ? item.value : line)),
				cursorLine,
				cursorCol: item.value.length,
			}),
		});
		tui.addChild(new Text(Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		tui.addChild(editor);
		tui.setFocus(editor);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("/");
		await new Promise((resolve) => setImmediate(resolve));
		await terminal.waitForRender();
		expect(editor.isShowingAutocomplete()).toBe(true);
		const topWithMenu = tui.viewportTop;
		terminal.sendInput("\x1b[6~"); // PageDown pages the menu
		await terminal.waitForRender();
		expect(tui.viewportTop).toBe(topWithMenu);

		terminal.sendInput("\r");
		await terminal.waitForRender();
		expect(submitted).toBe("/command-5");
		expect(editor.isShowingAutocomplete()).toBe(false);
		const topWithoutMenu = tui.viewportTop;
		terminal.sendInput("\x1b[5~"); // PageUp scrolls the transcript again
		await terminal.waitForRender();
		expect(tui.viewportTop < topWithoutMenu).toBe(true);
		tui.stop();
	});

	it("closes active search when clicking a focusable editor while keeping search open on scroll, wheel focus results, selection, and search-box clicks", async () => {
		const terminal = new VirtualTerminal(80, 12);
		const tui = new TuiAltScreen(terminal);
		const scrollView = new ScrollView(
			new Text(Array.from({ length: 20 }, (_, index) => `alpha line ${index + 1}`).join("\n"), 0, 0),
			{ primary: true },
		);
		const wheelFocusRegion = new MouseRegion(new Text("wheel strip", 0, 0), (event) =>
			event.type === "wheel" ? { handled: true, focus: true } : undefined,
		);
		const editor = new Editor(tui, defaultEditorTheme);
		tui.setLayoutRoot(new VStack([{ component: scrollView, basis: 0, grow: 1 }, wheelFocusRegion, editor]));
		tui.setFocus(editor);
		tui.start();
		await terminal.waitForRender();

		tui.openSearch("alpha");
		await terminal.waitForRender();
		expect(editor.focused).toBe(false);
		expect(terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next"))).toBeTruthy();

		const wheelStripRow = terminal.getViewport().findIndex((line) => line.includes("wheel strip"));
		expect(wheelStripRow >= 0).toBeTruthy();
		terminal.sendInput(`\x1b[<64;3;${wheelStripRow + 1}M`);
		terminal.sendInput("\x1b[<64;5;3M");
		terminal.sendInput("\x1b[<0;2;2M");
		terminal.sendInput("\x1b[<32;6;2M");
		terminal.sendInput("\x1b[<0;6;2m");
		await terminal.waitForRender();
		expect(terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next"))).toBeTruthy();
		expect(tui.getFocusedComponent()).not.toBe(wheelFocusRegion);

		const searchRow = terminal.getViewport().findIndex((line) => line.includes("alpha") && line.includes("/20"));
		expect(searchRow >= 0).toBeTruthy();
		const searchCol = terminal.getViewport()[searchRow]!.indexOf("alpha") + 1;
		terminal.sendInput(`\x1b[<0;${searchCol};${searchRow + 1}M`);
		terminal.sendInput(`\x1b[<0;${searchCol};${searchRow + 1}m`);
		terminal.sendInput("x");
		await terminal.waitForRender();
		expect(terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next"))).toBeTruthy();
		expect(editor.getText()).toBe("");

		const editorRow = wheelStripRow + 3;
		terminal.sendInput(`\x1b[<0;5;${editorRow}M`);
		terminal.sendInput(`\x1b[<0;5;${editorRow}m`);
		await terminal.waitForRender();
		expect(!terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next"))).toBeTruthy();
		expect(editor.focused).toBe(true);
		expect(tui.getFocusedComponent()).toBe(editor);

		terminal.sendInput("hello");
		await terminal.waitForRender();
		expect(editor.getText()).toBe("hello");
		expect(!terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next"))).toBeTruthy();

		terminal.sendInput(`\x1b[<64;3;${wheelStripRow + 1}M`);
		await terminal.waitForRender();
		expect(tui.getFocusedComponent()).toBe(wheelFocusRegion);
		tui.stop();
	});

	it("contains wheel overscroll inside a ScrollView with overscroll contain without scrolling primary", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiAltScreen(terminal);
		const primary = new ScrollView(new Text("p1\np2\np3\np4\np5\np6\np7\np8", 0, 0), {
			follow: "end",
			primary: true,
		});
		const dockScroll = new ScrollView(new Text("d1\nd2\nd3\nd4", 0, 0), {
			overscroll: "contain",
		});
		tui.setLayoutRoot(
			new VStack([
				{ component: primary, basis: 0, grow: 1, shrink: 1 },
				{ component: dockScroll, basis: 2, shrink: 0 },
			]),
		);
		tui.start();
		await terminal.waitForRender();
		expect(primary.scrollTop).toBe(4);
		expect(dockScroll.scrollTop).toBe(0);

		terminal.sendInput("\x1b[<64;2;5M");
		terminal.sendInput("\x1b[<64;2;5M");
		await terminal.waitForRender();
		expect(primary.scrollTop).toBe(4);
		expect(dockScroll.scrollTop).toBe(0);
		tui.stop();
	});

	it("synthesizes click with 1-column horizontal tolerance while rejecting wider horizontal or vertical drift", async () => {
		const terminal = new VirtualTerminal(20, 3);
		const tui = new TuiAltScreen(terminal);
		const clicks: Array<{ x: number; y: number; count: number }> = [];
		tui.addChild({
			render: () => ["[ Confirm ]", "second row"],
			invalidate: () => {},
			handleMouse: (event) => {
				if (event.type === "press") return { handled: true };
				if (event.type === "click") {
					clicks.push({ x: event.x, y: event.y, count: event.clickCount ?? 1 });
					return { handled: true };
				}
				return undefined;
			},
		});
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;4;1M");
		terminal.sendInput("\x1b[<0;5;1m");
		terminal.sendInput("\x1b[<0;5;1M");
		terminal.sendInput("\x1b[<0;4;1m");
		terminal.sendInput("\x1b[<0;11;1M");
		terminal.sendInput("\x1b[<0;12;1m");
		terminal.sendInput("\x1b[<0;4;1M");
		terminal.sendInput("\x1b[<0;6;1m");
		terminal.sendInput("\x1b[<0;4;1M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();

		expect(clicks).toStrictEqual([
			{ x: 3, y: 0, count: 1 },
			{ x: 4, y: 0, count: 2 },
			{ x: 10, y: 0, count: 1 },
		]);
		tui.stop();
	});

	it("copies only inner ScrollView text without Box side borders when drag-selecting inside a Box or its padding, and routes wheel on Box frame", async () => {
		let copied = "";
		const terminal = new VirtualTerminal(16, 6);
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			copySelection: async (text) => {
				copied = text;
				return true;
			},
		});
		const primary = new ScrollView(new Text("p1\np2\np3\np4\np5\np6", 0, 0), {
			primary: true,
		});
		const scrollView = new ScrollView(new Text("alpha\nbeta\ngamma\ndelta", 0, 0), {
			overscroll: "contain",
		});
		const box = new Box({ border: true, padding: { left: 1 } });
		box.addChild(scrollView);
		tui.setLayoutRoot(
			new VStack([
				{ component: primary, basis: 2, shrink: 0 },
				{ component: box, basis: 4, shrink: 0 },
			]),
		);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;2;4M");
		terminal.sendInput("\x1b[<32;7;5M");
		terminal.sendInput("\x1b[<0;7;5m");
		await terminal.waitForRender();
		expect(copied).toBe("alpha\nbeta");

		terminal.sendInput("\x1b[<65;2;4M");
		terminal.sendInput("\x1b[<65;1;3M");
		terminal.sendInput("\x1b[<65;1;3M");
		await terminal.waitForRender();
		expect(scrollView.scrollTop).toBe(2);
		expect(primary.scrollTop).toBe(0);

		const narrow = new VirtualTerminal(4, 2);
		const narrowTui = new TuiAltScreen(narrow);
		const squeezedBox = new Box({ border: { left: true }, padding: { left: 1 } });
		squeezedBox.addChild(new Text("Z", 0, 0));
		narrowTui.setLayoutRoot(
			new HStack([
				{ component: squeezedBox, basis: 1, shrink: 0 },
				{ component: new Text("OK", 0, 0), basis: 3, shrink: 0 },
			]),
		);
		narrowTui.start();
		await narrow.waitForRender();
		expect(narrow.getViewport()[0]?.replace(/\x1b\[[0-9;]*m/g, "").trimEnd()).toBe("│OK");
		narrowTui.stop();
		tui.stop();
	});
});
