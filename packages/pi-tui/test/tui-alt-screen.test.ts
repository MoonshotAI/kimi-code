import assert from "node:assert";
import { describe, it } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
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
import type { ScreenLabels } from "../src/screen-labels.ts";
import {
	encodeITerm2,
	encodeKitty,
	hyperlink,
	registerKittyImageMetadata,
	resetCapabilitiesCache,
	setCapabilities,
} from "../src/terminal-image.ts";
import { CURSOR_MARKER, renderFakeCursor, type TuiMouseEvent } from "../src/tui.ts";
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

function showTranscript(tui: TuiAltScreen, text: string): ScrollView {
	const transcript = new ScrollView(new Text(text, 0, 0));
	tui.setLayoutRoot(transcript);
	return transcript;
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

function countNonMouseWrites(terminal: RecordingTerminal): number {
	return terminal.events.filter((event) => event.type === "write" && !event.data.startsWith("\x1b[?1000h")).length;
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
		assert.ok(output.includes("\x1b[7m"), "dragged text should be highlighted");
		assert.ok(!output.includes(CURSOR_MARKER), "internal cursor markers must not reach the terminal");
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
		assert.deepStrictEqual(copied, ["alpha", "alpha"]);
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
			assert.strictEqual(tui.viewportTop, scroll.scrollTop);
			const next = `top ${scroll.scrollTop}`;
			if (next === heading) return;
			heading = next;
			tui.requestRender();
			tui.requestRender();
		});
		tui.start();
		await terminal.waitForRender();
		assert.deepStrictEqual(observed, [3, 4, 4]);
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["top 4", "five", "six"],
		);
		assert.strictEqual(invalidations, 0);
		const frames = terminal.events.filter((event) => event.type === "write" && event.data.includes("\x1b[?2026h"));
		assert.strictEqual(frames.length, 1);
		dispose();
		scroll.scrollBy(-1);
		await terminal.waitForRender();
		assert.deepStrictEqual(observed, [3, 4, 4]);
		assert.strictEqual(terminal.getViewport()[1]?.trimEnd(), "four");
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
		tui.addLayoutEffect(() => assert.strictEqual(tui.viewportTop, scroll.scrollTop));
		tui.requestRender();
		await terminal.waitForRender();
		assert.strictEqual(tui.fullRedraws, redraws + 1);
		assert.strictEqual(countNonMouseWrites(terminal), 1);
		tui.stop();
	});

	it("bounds layout effects that keep requesting another pass", async () => {
		const terminal = new VirtualTerminal(20, 3);
		const tui = new TuiAltScreen(terminal);
		tui.start();
		await terminal.waitForRender();
		const dispose = tui.addLayoutEffect(() => tui.requestRender());
		assert.throws(() => tui.renderNow(), /Layout effects did not stabilize/);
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
			render: () =>
				pinned ? ["needle first", "needle second", "end"] : ["", "needle first", "needle second", "end"],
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
		assert.ok(terminal.getViewport().some((line) => line.includes("1/2")));
		assert.ok(
			terminal.events.some(
				(event) => event.type === "write" && event.data.includes("\x1b[42mneedle\x1b[49m first"),
			),
		);
		assert.ok(
			terminal.events.every(
				(event) => event.type !== "write" || !event.data.includes("\x1b[42mneedle\x1b[49m pill"),
			),
		);
		tui.stop();
	});

	it("coalesces view-only scroll requests made inside layout effects and re-renders when an effect changes content after scrolling", async () => {
		const terminal = new RecordingTerminal(20, 3);
		const tui = new TuiAltScreen(terminal);
		let heading = "";
		let bodyRenders = 0;
		const bodyText = new Text("one\ntwo\nthree\nfour\nfive\nsix", 0, 0);
		const body = {
			render: (width: number) => {
				bodyRenders += 1;
				return bodyText.render(width);
			},
			invalidate: () => bodyText.invalidate(),
		};
		const header = { render: () => (heading ? [heading] : []), invalidate: () => {} };
		const scroll = new ScrollView(body, { follow: "end", primary: true });
		tui.setLayoutRoot(
			new VStack([
				{ component: header, shrink: 0 },
				{ component: scroll, basis: 0, grow: 1 },
			]),
		);
		let snapToTopOnce = false;
		tui.addLayoutEffect(() => {
			if (snapToTopOnce && scroll.scrollTop !== 0) {
				snapToTopOnce = false;
				tui.scrollToTop();
				return;
			}
			const next = scroll.scrollTop === 0 ? "at top" : `top ${scroll.scrollTop}`;
			if (next === heading) return;
			heading = next;
			tui.requestRender();
		});
		tui.start();
		await terminal.waitForRender();
		assert.strictEqual(terminal.getViewport()[0]?.trimEnd(), "top 4");

		terminal.events.length = 0;
		snapToTopOnce = true;
		tui.scrollBy(-1);
		await terminal.waitForRender();
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["at top", "one", "two"],
		);
		const frames = terminal.events.filter((event) => event.type === "write" && event.data.includes("\x1b[?2026h"));
		assert.strictEqual(frames.length, 1);

		// Scrolling when the layout effect leaves content unchanged keeps body render count O(viewport).
		const rendersBeforeNoOpScroll = bodyRenders;
		tui.addLayoutEffect(() => {});
		tui.scrollBy(0);
		await terminal.waitForRender();
		assert.strictEqual(bodyRenders, rendersBeforeNoOpScroll);
		tui.stop();
	});

	it("renders a terminal-height viewport and preserves manual scroll position", async () => {
		const terminal = new VirtualTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		const text = new Text(Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0);
		tui.addChild(text);
		tui.start();
		await terminal.waitForRender();

		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 7", "line 8", "line 9", "line 10"],
		);
		assert.strictEqual(tui.isFollowingOutput, true);

		terminal.sendInput("\x1b[<64;1;1M");
		await terminal.waitForRender();
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 6", "line 7", "line 8", "line 9"],
		);
		assert.strictEqual(tui.viewportTop, 5);
		assert.strictEqual(tui.isFollowingOutput, false);

		text.setText(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"));
		tui.requestRender();
		await terminal.waitForRender();
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 6", "line 7", "line 8", "line 9"],
		);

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
		assert.ok(!terminal.getViewport().some((line) => line.includes("Jump to end")));

		terminal.sendInput("\x1b[<64;1;1M");
		await terminal.waitForRender();
		assert.strictEqual(transcript.isFollowingEnd, false);
		assert.strictEqual(terminal.getViewport()[3], "line 7  ↓ Jump to end         ");
		assert.strictEqual(terminal.getViewport()[4]?.trimEnd(), "editor");

		// Pressing next to the label starts a selection instead of jumping.
		terminal.sendInput("\x1b[<0;2;4M");
		terminal.sendInput("\x1b[<0;2;4m");
		await terminal.waitForRender();
		assert.strictEqual(transcript.isFollowingEnd, false);

		terminal.sendInput("\x1b[<0;15;4M");
		terminal.sendInput("\x1b[<0;15;4m");
		await terminal.waitForRender();
		assert.strictEqual(transcript.isFollowingEnd, true);
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 5", "line 6", "line 7", "line 8", "editor", "footer"],
		);
		tui.stop();
	});

	it("keeps the jump-to-end indicator centered as the auto scrollbar hides and reappears", async () => {
		// Regression test for #9136: auto scrollbar visibility must not move the indicator.
		const terminal = new VirtualTerminal(80, 6);
		const label = " ↓ Jump to latest message · End ";
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			scrollToEndIndicator: () => label,
		});
		const transcript = new ScrollView(
			new Text(Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0),
			{ follow: "end", primary: true, scrollbar: "auto", scrollbarHideDelayMs: 0 },
		);
		tui.setLayoutRoot(transcript);
		tui.start();
		try {
			await terminal.waitForRender();

			// Scrolling over the track keeps the scrollbar visible until the pointer leaves.
			terminal.sendInput("\x1b[<64;80;1M");
			await terminal.waitForRender();
			assert.strictEqual(transcript.isScrollbarVisible, true);
			assert.strictEqual(transcript.isFollowingEnd, false);
			const scrollTop = transcript.scrollTop;
			const visibleColumn = terminal.getViewport()[5].indexOf(label);

			// Leaving the track lets the auto-hide timer expire without changing the content.
			terminal.sendInput("\x1b[<35;79;1M");
			await terminal.waitForRender();
			assert.strictEqual(transcript.isScrollbarVisible, false);
			assert.strictEqual(transcript.scrollTop, scrollTop);
			const hiddenColumn = terminal.getViewport()[5].indexOf(label);

			terminal.sendInput("\x1b[<35;80;1M");
			await terminal.waitForRender();
			assert.strictEqual(transcript.isScrollbarVisible, true);
			assert.strictEqual(transcript.scrollTop, scrollTop);
			const revealedColumn = terminal.getViewport()[5].indexOf(label);

			assert.deepStrictEqual([visibleColumn, hiddenColumn, revealedColumn], [24, 24, 24]);
		} finally {
			tui.stop();
		}
	});

	it("leaves the scrollbar visible and clickable when the jump-to-end indicator spans the transcript", async () => {
		// Regression coverage for #9136: centering must not paint or capture clicks over the scrollbar.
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
		assert.strictEqual(transcript.isFollowingEnd, false);

		// The indicator must not intercept a press on the scrollbar's last column.
		assert.strictEqual(terminal.getViewport()[3], `${"↓".repeat(29)}┃`);
		terminal.sendInput("\x1b[<0;30;4M");
		terminal.sendInput("\x1b[<0;30;4m");
		await terminal.waitForRender();
		assert.strictEqual(transcript.isFollowingEnd, false);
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

		assert.strictEqual(transcript.isFollowingEnd, false);
		assert.ok(!terminal.getViewport().some((line) => line.includes("Jump to end")));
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

		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 5", "line 6", "line 7", "line 8", "editor", "footer"],
		);

		// Wheel over the dock falls back to the primary transcript scroll view.
		terminal.sendInput("\x1b[<64;1;6M");
		await terminal.waitForRender();
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 4", "line 5", "line 6", "line 7", "editor", "footer"],
		);
		assert.strictEqual(transcript.isFollowingEnd, false);

		transcriptText.setText(Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n"));
		tui.requestRender();
		await terminal.waitForRender();
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 4", "line 5", "line 6", "line 7", "editor", "footer"],
		);

		tui.scrollToBottom();
		await terminal.waitForRender();
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 7", "line 8", "line 9", "line 10", "editor", "footer"],
		);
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

		assert.strictEqual(invalidated, true);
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
		assert.strictEqual(left.scrollTop, 3);
		assert.strictEqual(right.scrollTop, 2);
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["a4        b3", "a5        b4", "a6        b5", "a7        b6"],
		);
		tui.stop();
	});

	// #9549: re-rendering a long transcript on every wheel event saturated a core.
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
		assert.strictEqual(renders, initialRenders);
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 5", "line 6", "line 7", "line 8"],
		);

		text.setText("changed");
		tui.requestRender();
		await terminal.waitForRender();
		assert.ok(renders > initialRenders);
		assert.strictEqual(terminal.getViewport()[0]?.trimEnd(), "changed");
		tui.stop();
	});

	it("scrolls faster while Alt is held during wheel input", async () => {
		const terminal = new VirtualTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		const text = new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0);
		tui.addChild(text);
		tui.start();
		await terminal.waitForRender();
		assert.strictEqual(tui.viewportTop, 8);

		// Alt modifier sets bit 8 on the wheel button (72 = 64 + 8).
		terminal.sendInput("\x1b[<72;1;1M");
		await terminal.waitForRender();
		assert.strictEqual(tui.viewportTop, 3);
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
		assert.strictEqual(selections, 0);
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
			assert.ok(directWrites.includes("\x1b[?1003h"));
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
				assert.ok(writes.includes("\x1b[?1002h"), `${name} should enable button-motion tracking`);
				assert.ok(!writes.includes("\x1b[?1003h"), `${name} should not enable all-motion tracking`);
				assert.ok(writes.includes("\x1b[?1006h"), `${name} should enable SGR mouse encoding`);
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
		assert.ok(platformDescriptor);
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
			assert.strictEqual(pasteCount, 1);

			process.env.TERM_PROGRAM = "vscode";
			terminal.sendInput("\x1b[<2;1;1M");
			assert.strictEqual(pasteCount, 1);

			process.env.TERM_PROGRAM = "Tabby";
			terminal.sendInput("\x1b[<2;1;1M");
			assert.strictEqual(pasteCount, 1);

			Object.defineProperty(process, "platform", { configurable: true, value: "linux" });
			delete process.env.TERM_PROGRAM;
			terminal.sendInput("\x1b[<2;1;1M");
			assert.strictEqual(pasteCount, 1);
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
		assert.strictEqual(scrollView.isScrollbarVisible, false);

		terminal.sendInput("\x1b[<35;10;3M");
		await terminal.waitForRender();
		assert.strictEqual(scrollView.isScrollbarVisible, true);
		assert.strictEqual(scrollView.isScrollbarActive, true);
		assert.ok(terminal.getViewport().some((line) => /[│█]/.test(line)));

		terminal.sendInput("\x1b[<35;9;3M");
		await new Promise((resolve) => setTimeout(resolve, 40));
		await terminal.waitForRender();
		assert.strictEqual(scrollView.isScrollbarVisible, false);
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
		assert.strictEqual(scrollView.scrollTop, 0);

		terminal.sendInput("\x1b[<0;10;6M");
		await terminal.waitForRender();
		assert.strictEqual(scrollView.scrollTop, 20);

		terminal.sendInput("\x1b[<32;10;10M");
		await terminal.waitForRender();
		assert.strictEqual(scrollView.scrollTop, 40);

		terminal.sendInput("\x1b[<0;10;10m");
		await terminal.waitForRender();
		assert.ok(terminal.events.every((event) => event.type !== "write" || !event.data.includes("\x1b]52;c;")));
		tui.stop();
	});

	// #9758: wheel line counts can change at runtime; Alt keeps its multiplier.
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
			assert.deepStrictEqual(deltas, [-3, 2, -10]);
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
		assert.strictEqual(inner.scrollTop, 3);
		assert.strictEqual(outer.scrollTop, 0);

		terminal.sendInput("\x1b[<65;1;1M");
		await terminal.waitForRender();
		assert.strictEqual(inner.scrollTop, 4);
		assert.strictEqual(outer.scrollTop, 2);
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
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 1", "line 2", "line 3", "line 4", "line 5", "line 6", "line 7", "line 8"],
		);

		terminal.sendInput("\x1b[57422u");
		terminal.sendInput("\x1b[57422;1:3u");
		await terminal.waitForRender();
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 5", "line 6", "line 7", "line 8", "line 9", "line 10", "line 11", "line 12"],
		);

		terminal.sendInput("\x1b[7^");
		await terminal.waitForRender();
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 1", "line 2", "line 3", "line 4", "line 5", "line 6", "line 7", "line 8"],
		);

		terminal.sendInput("\x1b[8^");
		await terminal.waitForRender();
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 5", "line 6", "line 7", "line 8", "line 9", "line 10", "line 11", "line 12"],
		);

		tui.stop();
	});

	it("searches normalized rendered transcript text across rows", () => {
		assert.deepStrictEqual(findAltScreenSearchMatches(["alpha QUICK", "brown fox"], "quick brown"), [
			{
				segments: [
					{ row: 0, startCol: 6, endCol: 11 },
					{ row: 1, startCol: 0, endCol: 5 },
				],
			},
		]);
	});

	it("maps normalized ASCII and Unicode search matches back to rendered columns", () => {
		assert.deepStrictEqual(findAltScreenSearchMatches(["\x1b[31mfoo  bar\x1b[0m", "A界🙂éZ"], "oo   bar\nA界🙂é"), [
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
		assert.strictEqual(initial.changed, true);
		assert.strictEqual(initial.matches.length, 1);

		const cached = index.search(["alpha needle", "omega"], "needle");
		assert.strictEqual(cached.changed, false);
		assert.strictEqual(cached.matches, initial.matches);

		const changedQuery = index.search(["alpha needle", "omega"], "omega");
		assert.strictEqual(changedQuery.changed, true);
		assert.notStrictEqual(changedQuery.matches, initial.matches);
		assert.deepStrictEqual(changedQuery.matches[0]?.segments, [{ row: 1, startCol: 0, endCol: 5 }]);

		const changedLines = index.search(["alpha needle", "no match"], "omega");
		assert.strictEqual(changedLines.changed, true);
		assert.deepStrictEqual(changedLines.matches, []);
	});

	it("renders transcript search with a muted placeholder and right-aligned controls", () => {
		const component = new AltScreenSearchComponent(() => {});
		const rendered = component.render(48);
		const lines = rendered.map((line) => stripTerminalSequences(line));

		assert.strictEqual(lines.length, 3);
		assert.ok(lines.every((line) => visibleWidth(line) === 48));
		assert.match(lines[0] ?? "", /^┌─+┐$/);
		assert.match(lines[1] ?? "", /^│ Find in transcript +│$/);
		assert.ok(rendered[1]?.includes("\x1b[2m"));
		assert.match(lines[2] ?? "", /^└─+ ↑ Previous · ↓ Next ─┘$/);
		const controls = lines[2] ?? "";
		assert.strictEqual(component.getNavigationDirectionAt(2, controls.indexOf("↑")), -1);
		assert.strictEqual(component.getNavigationDirectionAt(2, controls.indexOf("Previous") + 4), -1);
		assert.strictEqual(component.getNavigationDirectionAt(2, controls.indexOf("·")), undefined);
		assert.strictEqual(component.getNavigationDirectionAt(2, controls.indexOf("↓")), 1);
		assert.strictEqual(component.getNavigationDirectionAt(2, controls.indexOf("Next") + 2), 1);

		component.handleInput("n");
		component.setResult(0, 2);
		const populatedRender = component.render(48);
		const populated = populatedRender.map((line) => stripTerminalSequences(line));
		assert.ok(populated[1]?.includes("n"));
		assert.ok(populated[1]?.includes("1/2"));
		assert.ok(populatedRender[1]?.includes("\x1b[2m 1/2 \x1b[22m"));
		assert.ok(!populated.some((line) => line.includes("Find in transcript")));
	});

	it("formats custom search controls, handles narrow fallback, and suppresses whitespace no-matches", () => {
		const originalKeybindings = getKeybindings();
		const changes: string[] = [];
		const component = new AltScreenSearchComponent((query) => changes.push(query));
		try {
			const narrow = component.render(20).map((line) => stripTerminalSequences(line));
			const narrowControls = narrow[2] ?? "";
			assert.match(narrowControls, /^└─+ ↑ ↓ ─┘$/);
			assert.strictEqual(component.getNavigationDirectionAt(2, narrowControls.indexOf("↑")), -1);
			assert.strictEqual(component.getNavigationDirectionAt(2, narrowControls.indexOf("↑") + 1), undefined);
			assert.strictEqual(component.getNavigationDirectionAt(2, narrowControls.indexOf("↓")), 1);

			setKeybindings(
				new KeybindingsManager(TUI_KEYBINDINGS, {
					"tui.altScreen.searchPrevious": ["shift+enter", "ctrl+shift+g"],
					"tui.altScreen.searchNext": ["enter", "ctrl+g"],
				}),
			);
			const keyNameLines = component.render(48).map((line) => stripTerminalSequences(line));
			const keyNameControls = keyNameLines[2] ?? "";
			assert.match(keyNameControls, /^└─+ ↑ Shift\+Enter · ↓ Enter ─┘$/);
			assert.strictEqual(component.getNavigationDirectionAt(2, keyNameControls.indexOf("Shift+Enter") + 5), -1);
			assert.strictEqual(component.getNavigationDirectionAt(2, keyNameControls.lastIndexOf("Enter") + 2), 1);

			setKeybindings(
				new KeybindingsManager(TUI_KEYBINDINGS, {
					"tui.altScreen.searchPrevious": "down",
					"tui.altScreen.searchNext": "up",
				}),
			);
			const reversedLines = component.render(48).map((line) => stripTerminalSequences(line));
			assert.match(reversedLines[2] ?? "", /^└─+ ↑ Down · ↓ Up ─┘$/);

			component.setQuery("   ");
			component.setResult(-1, 0);
			assert.deepStrictEqual(changes, []);
			const whitespaceLines = component.render(48).map((line) => stripTerminalSequences(line));
			assert.ok(!whitespaceLines.some((line) => line.includes("No matches")));

			component.setQuery("missing");
			component.setResult(-1, 0);
			const missingLines = component.render(48).map((line) => stripTerminalSequences(line));
			assert.ok(missingLines.some((line) => line.includes("No matches")));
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
			assert.ok(terminal.getViewport().some((line) => line.includes("1/2")));
			assert.ok(terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next")));

			terminal.sendInput("\x1b[B");
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes("2/2")));

			terminal.sendInput("\x1b[A");
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes("1/2")));

			terminal.sendInput("\x06");
			await terminal.waitForRender();
			assert.ok(!terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next")));

			terminal.sendInput("\x1b[102;6u");
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next")));

			terminal.sendInput("\x1b[102;6u");
			await terminal.waitForRender();
			assert.ok(!terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next")));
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
			assert.ok(terminal.getViewport().some((line) => line.includes("Find in transcript")));

			terminal.sendInput("\x1b");
			await terminal.waitForRender();
			assert.ok(!terminal.getViewport().some((line) => line.includes("Find in transcript")));

			tui.openSearch("needle");
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes("needle") && line.includes("2/2")));

			terminal.sendInput("\x7f");
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes("needl ") && line.includes("3/3")));
		} finally {
			tui.stop();
		}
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
			assert.ok(terminal.getViewport().some((line) => line.includes("needle") && line.includes("2/2")));

			tui.setFocus(null);
			tui.setFocus(editor);
			terminal.sendInput("z");
			assert.deepStrictEqual(editorInputs, ["z"]);

			tui.openSearch();
			await terminal.waitForRender();
			assert.notStrictEqual(tui.getFocusedComponent(), editor);
			assert.ok(terminal.getViewport().some((line) => line.includes("needle") && line.includes("2/2")));
			terminal.sendInput("\x07");
			await terminal.waitForRender();
			assert.deepStrictEqual(editorInputs, ["z"]);
			assert.ok(terminal.getViewport().some((line) => line.includes("1/2")));
			terminal.sendInput("\x1b[103;6u");
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes("2/2")));

			tui.scrollToTop();
			await terminal.waitForRender();
			assert.strictEqual(transcript.scrollTop, 0);
			assert.ok(terminal.getViewport().some((line) => line.includes("2/2")));

			const sameQueryEventCount = terminal.events.length;
			tui.openSearch("needle");
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes("1/2")));
			assert.ok(terminal.getViewport().some((line) => line.includes("line 2 needle one")));
			assert.ok(
				terminal.events
					.slice(sameQueryEventCount)
					.every((event) => event.type !== "write" || !event.data.includes("No matches")),
			);

			tui.openSearch("alpha");
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes("alpha") && line.includes("1/1")));
			assert.ok(terminal.getViewport().some((line) => line.includes("line 3 alpha target")));

			tui.scrollToBottom();
			await terminal.waitForRender();
			assert.ok(!terminal.getViewport().some((line) => line.includes("line 3 alpha target")));

			const recenterEventCount = terminal.events.length;
			tui.openSearch("alpha");
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes("alpha") && line.includes("1/1")));
			assert.ok(terminal.getViewport().some((line) => line.includes("line 3 alpha target")));
			assert.ok(
				terminal.events
					.slice(recenterEventCount)
					.every((event) => event.type !== "write" || !event.data.includes("No matches")),
			);

			tui.openSearch("quick\r\nbrown\nfox\tend");
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes("quick brown fox end") && line.includes("1/1")));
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
		assert.ok(viewport.some((line) => line.includes("1/2")));
		assert.ok(viewport.some((line) => line.includes("↑ Previous · ↓ Next")));

		let arrowRow = viewport.findIndex((line) => line.includes("↑") && line.includes("↓"));
		let arrowColumn = viewport[arrowRow]?.lastIndexOf("Next") ?? -1;
		assert.ok(arrowRow >= 0 && arrowColumn >= 0);
		const hoverEventCount = terminal.events.length;
		terminal.sendInput(`\x1b[<35;${arrowColumn + 1};${arrowRow + 1}M`);
		await terminal.waitForRender();
		assert.ok(
			terminal.events
				.slice(hoverEventCount)
				.some((event) => event.type === "write" && event.data.includes("\x1b[45m↓ Next\x1b[49m")),
		);
		terminal.sendInput(`\x1b[<0;${arrowColumn + 1};${arrowRow + 1}M`);
		await terminal.waitForRender();
		viewport = terminal.getViewport();
		assert.ok(viewport.some((line) => line.includes("2/2")));
		assert.ok(viewport.some((line) => line.includes("↑ Previous · ↓ Next")));

		arrowRow = viewport.findIndex((line) => line.includes("↑") && line.includes("↓"));
		arrowColumn = (viewport[arrowRow]?.indexOf("Previous") ?? -3) + 3;
		assert.ok(arrowRow >= 0 && arrowColumn >= 0);
		terminal.sendInput(`\x1b[<0;${arrowColumn + 1};${arrowRow + 1}M`);
		await terminal.waitForRender();
		assert.ok(terminal.getViewport().some((line) => line.includes("1/2")));
		assert.ok(terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next")));

		terminal.sendInput("\x1b[102;6u");
		await terminal.waitForRender();
		assert.ok(!terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next")));
		tui.stop();
	});

	it("shows the search labels the app gives, and lays out and clicks them by the columns they take", async () => {
		const originalKeybindings = getKeybindings();
		const terminal = new VirtualTerminal(80, 6);
		let labels: Partial<ScreenLabels> = {
			searchPlaceholder: "在对话中查找",
			searchNoMatches: "没有匹配",
			searchPrevious: "上一个",
			searchNext: "下一个",
		};
		const tui = new TuiAltScreen(terminal, undefined, undefined, { labels: () => labels });
		tui.addChild(new Text("needle one\n\n\n\nneedle two", 0, 0));
		tui.start();
		try {
			await terminal.waitForRender();
			const box = () => terminal.getViewport().slice(1, 4).map((line) => line.trim());
			const clickLastColumnOf = async (text: string) => {
				const line = terminal.getViewport()[3] ?? "";
				assert.ok(line.includes(text), line);
				const column = visibleWidth(line.slice(0, line.indexOf(text) + text.length));
				terminal.sendInput(`\x1b[<0;${column};4M`);
				terminal.sendInput(`\x1b[<0;${column};4m`);
				await terminal.waitForRender();
			};

			tui.openSearch();
			await terminal.waitForRender();
			assert.deepStrictEqual(box(), [
				`┌${"─".repeat(30)}┐`,
				`│ 在对话中查找${" ".repeat(17)}│`,
				`└${"─".repeat(8)} ↑ 上一个 · ↓ 下一个 ─┘`,
			]);
			terminal.sendInput("zz");
			await terminal.waitForRender();
			assert.strictEqual(box()[1], `│ zz${" ".repeat(17)} 没有匹配 │`);

			tui.openSearch("needle");
			await terminal.waitForRender();
			assert.match(box()[1] ?? "", / 1\/2 │$/);
			await clickLastColumnOf("下一个");
			assert.match(box()[1] ?? "", / 2\/2 │$/);
			await clickLastColumnOf(" ·");
			assert.match(box()[1] ?? "", / 2\/2 │$/);
			await clickLastColumnOf("上一个");
			assert.match(box()[1] ?? "", / 1\/2 │$/);

			terminal.resize(26, 6);
			await terminal.waitForRender();
			assert.strictEqual(box()[2], "└ ↑ 上一个 · ↓ 下一个 ─┘");
			terminal.resize(25, 6);
			await terminal.waitForRender();
			assert.strictEqual(box()[2], `└${"─".repeat(15)} ↑ ↓ ─┘`);
			await clickLastColumnOf("↓");
			assert.match(box()[1] ?? "", / 2\/2 │$/);

			terminal.resize(80, 6);
			terminal.sendInput("\x1b");
			labels = { searchPlaceholder: "Rechercher", searchNext: "Suivant" };
			tui.openSearch();
			await terminal.waitForRender();
			assert.match(box()[1] ?? "", /^│ Rechercher +│$/);
			assert.match(box()[2] ?? "", /^└─+ ↑ Previous · ↓ Suivant ─┘$/);

			setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS, { "tui.altScreen.searchNext": "enter" }));
			tui.requestRender();
			await terminal.waitForRender();
			assert.match(box()[2] ?? "", /^└─+ ↑ Previous · ↓ Enter ─┘$/);
		} finally {
			setKeybindings(originalKeybindings);
			tui.stop();
		}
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
		assert.ok(viewport.some((line) => line.includes("1/2")));
		assert.ok(!viewport.some((line) => line.includes("2/2")));

		const boxBottomRow = viewport.findIndex((line) => line.startsWith("└"));
		assert.ok(boxBottomRow >= 0);
		terminal.sendInput(`\x1b[<0;24;${boxBottomRow + 1}M`);
		await terminal.waitForRender();

		viewport = terminal.getViewport();
		assert.ok(viewport.some((line) => line.includes("1/2")));
		assert.ok(!viewport.some((line) => line.includes("2/2")));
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

		assert.ok(
			terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b[42mneedle\x1b[49m")),
		);
		assert.ok(
			terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b[41mneedle\x1b[49m")),
		);
		tui.stop();
	});

	// #9549: scroll frames reuse earlier output; search must still see content that changed in between.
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
		assert.ok(terminal.getViewport().some((line) => line.includes("1/1")));

		for (let index = 0; index < 3; index++) terminal.sendInput("\x1b[<65;1;4M");
		await terminal.waitForRender();
		const scrolledTop = transcript.scrollTop;
		assert.ok(scrolledTop > 0);

		lines[10] = "line 11 needle two";
		transcriptText.setText(lines.join("\n"));
		tui.requestRender();
		await terminal.waitForRender();
		assert.ok(terminal.getViewport().some((line) => line.includes("1/2")));

		terminal.sendInput("\x1b[103;6u");
		await terminal.waitForRender();
		assert.ok(terminal.getViewport().some((line) => line.includes("2/2")));
		assert.ok(terminal.getViewport().some((line) => line.includes("line 11 needle two")));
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
		assert.strictEqual(transcript.isFollowingEnd, false);
		assert.ok(terminal.getViewport().some((line) => line.includes("2/2")));
		assert.ok(terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next")));
		assert.ok(terminal.getViewport().some((line) => line.includes("line 10 needle two")));
		assert.deepStrictEqual(editorInputs, []);
		assert.ok(
			terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b[1;7mneedle\x1b[22;27m")),
		);

		for (let index = 0; index < 6; index++) terminal.sendInput("\x1b[<64;1;4M");
		await terminal.waitForRender();
		assert.strictEqual(transcript.scrollTop, 0);
		assert.ok(terminal.getViewport().some((line) => line.includes("needle") && line.includes("2/2")));

		terminal.sendInput("\x07");
		await terminal.waitForRender();
		assert.ok(terminal.getViewport().some((line) => line.includes("1/2")));
		assert.ok(terminal.getViewport().some((line) => line.includes("line 5 needle one")));

		terminal.sendInput("\x1b[103;6u");
		await terminal.waitForRender();
		assert.ok(terminal.getViewport().some((line) => line.includes("2/2")));
		assert.ok(terminal.getViewport().some((line) => line.includes("line 10 needle two")));

		terminal.sendInput("\x1b");
		terminal.sendInput("x");
		await terminal.waitForRender();
		assert.ok(!terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next")));
		assert.deepStrictEqual(editorInputs, ["x"]);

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
			assert.strictEqual(tui.viewportTop, 20);

			terminal.sendInput("\x15");
			await terminal.waitForRender();
			assert.strictEqual(tui.viewportTop, 15);

			terminal.sendInput("\x04");
			await terminal.waitForRender();
			assert.strictEqual(tui.viewportTop, 20);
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
		assert.strictEqual(transcript.scrollTop, 0);
		assert.deepStrictEqual(editorInputs, inputs);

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
		assert.deepStrictEqual(seenByApp, ["\x1b[O", "\x1b[I"]);

		tui.stop();
	});

	it("recovers terminal focus on keys and pastes before the viewport consumes them", async (context) => {
		const terminal = new VirtualTerminal(32, 8);
		const tui = new TuiAltScreen(terminal);
		tui.setLayoutRoot(new ScrollView(new Text("line\n".repeat(30), 0, 0), { follow: "end" }));
		const order: string[] = [];
		tui.recoverTerminalFocus = () => order.push("recover");
		tui.addInputListener(() => {
			order.push("listener");
			return { consume: true };
		});
		tui.start();
		context.after(() => tui.stop());
		await terminal.waitForRender();

		const check = (data: string, ...expected: string[]) => {
			terminal.sendInput(data);
			assert.deepStrictEqual(order.splice(0), expected, JSON.stringify(data));
		};
		const reportsAndFragments = [
			"\x1b[1;2R", "\x1b[?1;2c", "\x1b]11;rgb:0/0/0\x07", "\x1b[97;1:3u",
			"\x1b[", "\x1b[1", "\x1b[3", "\x1b[200~", "\x80",
		];
		const keysAndPastes = [
			"\x1b", "\r", "中", "🙂", "\x1b[20013u", "\x1b[200~one\ntwo\x1b[201~",
			"\x1b[1~", "\x1b[4~", "\x1b[7~", "\x1b[8~", "\x1b[3$", "\x1b[3^",
		];
		for (const data of reportsAndFragments) check(data, "listener");
		for (const data of keysAndPastes) check(data, "recover", "listener");
		const before = tui.viewportTop;
		check("\x1b[5~", "recover");
		assert.ok(tui.viewportTop < before);
	});

	it("ignores the mouse gesture that refocuses the terminal and accepts the next deliberate click", async (context) => {
		context.mock.timers.enable({ apis: ["Date"] });
		context.mock.timers.setTime(1_000);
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
		assert.strictEqual(clicks, 0);

		context.mock.timers.setTime(1_300);
		terminal.sendInput("\x1b[<0;2;1M");
		terminal.sendInput("\x1b[<0;2;1m");
		assert.strictEqual(clicks, 1);
		tui.stop();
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
		assert.strictEqual(clicks, 1);
		tui.stop();
	});

	it("does not open an OSC 8 hyperlink with the refocusing gesture", async (context) => {
		context.mock.timers.enable({ apis: ["Date"] });
		context.mock.timers.setTime(1_000);
		const terminal = new VirtualTerminal(20, 3);
		const openedUrls: string[] = [];
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			refocusMouseGuardMs: 300,
			openUrl: (url) => openedUrls.push(url),
		});
		const url = "https://example.test";
		tui.addChild(new Text(hyperlink("link", url), 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[O");
		terminal.sendInput("\x1b[I");
		terminal.sendInput("\x1b[<0;2;1M");
		terminal.sendInput("\x1b[<0;2;1m");
		assert.deepStrictEqual(openedUrls, []);

		context.mock.timers.setTime(1_300);
		terminal.sendInput("\x1b[<0;2;1M");
		terminal.sendInput("\x1b[<0;2;1m");
		assert.deepStrictEqual(openedUrls, [url]);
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
			assert.strictEqual(tui.viewportTop, 20);

			terminal.sendInput("\x19");
			await terminal.waitForRender();
			assert.strictEqual(tui.viewportTop, 19);

			terminal.sendInput("\x05");
			await terminal.waitForRender();
			assert.strictEqual(tui.viewportTop, 20);
		} finally {
			tui.stop();
			setKeybindings(originalKeybindings);
		}
	});

	it("routes Home and End to the focused component and Ctrl+Home/End to the transcript", async () => {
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

		const bottom = transcript.scrollTop;
		assert.ok(bottom > 0);

		// #10314: unmodified Home/End belong to the editor in every UI mode.
		const editorKeys = ["\x1bOH", "\x1b[F", "\x1b[57423u", "\x1b[5;5~", "\x1b[6;5~"];
		for (const input of editorKeys) terminal.sendInput(input);
		await terminal.waitForRender();
		assert.strictEqual(transcript.scrollTop, bottom);
		assert.deepStrictEqual(editorInputs, editorKeys);

		terminal.sendInput("\x1b[1;5H");
		await terminal.waitForRender();
		assert.strictEqual(transcript.scrollTop, 0);

		terminal.sendInput("\x1b[1;5F");
		await terminal.waitForRender();
		assert.strictEqual(transcript.scrollTop, bottom);
		assert.strictEqual(transcript.isFollowingEnd, true);

		terminal.sendInput("\x1b[57423;5u");
		terminal.sendInput("\x1b[57423;5:3u");
		await terminal.waitForRender();
		assert.strictEqual(transcript.scrollTop, 0);

		terminal.sendInput("\x1b[6~");
		await terminal.waitForRender();
		assert.strictEqual(transcript.scrollTop, 1);
		assert.deepStrictEqual(editorInputs, editorKeys);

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
		assert.strictEqual(tui.viewportTop, 5);

		terminal.sendInput("\x1b[57419;6u");
		terminal.sendInput("\x1b[57419;6:3u");
		await terminal.waitForRender();
		assert.strictEqual(tui.viewportTop, 4);
		assert.strictEqual(terminal.getViewport()[0]?.trimEnd(), "message 3");

		terminal.sendInput("\x1b[1;6A");
		await terminal.waitForRender();
		assert.strictEqual(tui.viewportTop, 2);
		assert.strictEqual(terminal.getViewport()[0]?.trimEnd(), "message 2");

		terminal.sendInput("\x1b[57420;6u");
		terminal.sendInput("\x1b[57420;6:3u");
		await terminal.waitForRender();
		assert.strictEqual(tui.viewportTop, 4);
		assert.strictEqual(terminal.getViewport()[0]?.trimEnd(), "message 3");

		terminal.sendInput("\x1b[1;6B");
		await terminal.waitForRender();
		assert.strictEqual(tui.viewportTop, 5);
		assert.strictEqual(terminal.getViewport()[1]?.trimEnd(), "message 4");
		assert.strictEqual(tui.isFollowingOutput, true);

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
			assert.ok(terminal.events.every((event) => event.type !== "write" || !event.data.includes("\x1b_G")));
			assert.ok(terminal.events.every((event) => event.type !== "write" || !event.data.includes("\x1b]133;")));
			assert.ok(terminal.events.every((event) => event.type !== "write" || !event.data.includes("\x1b]1337;File=")));
			assert.ok(terminal.events.some((event) => event.type === "write" && event.data.includes("[Image:")));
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
			assert.ok(
				terminal.events.slice(eventCount).some((event) => event.type === "write" && event.data.includes("\x1b[2J")),
			);
			tui.stop();
		} finally {
			resetCapabilitiesCache();
		}
	});

	it("shows only the text of a line that places a multi-row iTerm2 image", async () => {
		setCapabilities({ images: "iterm2", trueColor: true, hyperlinks: true });
		try {
			const terminal = new VirtualTerminal(40, 6);
			const tui = new TuiAltScreen(terminal);
			const image = `\x1b[2A${encodeITerm2("AAAAmBBBBCCCCDDDDEEEEFFFF", { width: 10, height: 3 })}`;
			let label = "first label";
			tui.addChild({ render: () => ["", "", label + image, "after"], invalidate: () => {} });
			tui.start();
			await terminal.waitForRender();
			const rows = () => terminal.getViewport().map((row) => row.trimEnd());
			assert.deepStrictEqual(rows(), ["", "", "first label", "after", "", ""]);

			label = "label";
			tui.requestRender();
			await terminal.waitForRender();
			assert.deepStrictEqual(rows(), ["", "", "label", "after", "", ""]);
			tui.stop();
		} finally {
			resetCapabilitiesCache();
		}
	});

	for (const { name, image } of [
		{
			name: "an iTerm2 image that ends with ST",
			image: "\x1b[2A\x1b]1337;File=inline=1;width=10;height=3:AAAAmBBBBCCCC\x1b\\",
		},
		{
			name: "a Kitty image after a cursor movement",
			image: `\x1b[2A${encodeKitty("AAAA", { columns: 4, rows: 2, imageId: 777, moveCursor: false })}`,
		},
	]) {
		it(`writes no image data and keeps the rows above for ${name}`, async () => {
			setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
			try {
				const terminal = new VirtualTerminal(40, 5);
				const tui = new TuiAltScreen(terminal);
				tui.addChild({ render: () => ["first", "second", image, "after"], invalidate: () => {} });
				tui.start();
				await terminal.waitForRender();
				assert.deepStrictEqual(
					terminal.getViewport().map((row) => row.trimEnd()),
					["first", "second", "", "after", ""],
				);
				tui.stop();
			} finally {
				resetCapabilitiesCache();
			}
		});
	}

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

		assert.strictEqual(tui.viewportTop, 3);
		assert.ok(
			terminal.events.some(
				(event) => event.type === "write" && event.data.includes("i=123") && event.data.includes("y=66,h=34,r=1"),
			),
		);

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

		assert.strictEqual(tui.viewportTop, 3);
		assert.ok(
			terminal.events.some(
				(event) => event.type === "write" && event.data.includes("i=11271") && event.data.includes("y=66,h=34,r=1"),
			),
		);

		tui.stop();
	});

	it("crops a Kitty image whose placeholder rows contain text when its first line is above the viewport", async () => {
		// Regression test for #11271: borders or side-by-side text on placeholder rows stopped the search.
		const terminal = new RecordingTerminal(20, 3);
		const tui = new TuiAltScreen(terminal);
		const imageId = 11272;
		const imageLine = encodeKitty("AAAA", { columns: 2, rows: 3, imageId, moveCursor: false });
		registerKittyImageMetadata({ imageId, columns: 2, rows: 3, widthPx: 100, heightPx: 100 });
		tui.addChild({ render: () => ["before", imageLine, "   | side", "   | side"], invalidate: () => {} });
		tui.addChild({ render: () => ["after", "end"], invalidate: () => {} });
		tui.start();
		await terminal.waitForRender();

		assert.strictEqual(tui.viewportTop, 3);
		assert.ok(
			terminal.events.some(
				(event) => event.type === "write" && event.data.includes("i=11272") && event.data.includes("y=66,h=34,r=1"),
			),
		);

		tui.stop();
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
			assert.ok(redrawWrites.includes("\x1b_Ga=d,d=a,q=2\x1b\\"));
			assert.ok(placementIndex > redrawWrites.indexOf("changed"));
			assert.ok(!redrawWrites.includes("\x1b_Ga=T"));
		} finally {
			tui?.stop();
			resetCapabilitiesCache();
		}
	});

	it("keeps uploaded Kitty images across a full redraw", async () => {
		// Regression test for #12010: Kitty frees image data without placements on ED 2, so a full redraw
		// that deleted placements and then cleared the screen left placement-only reuse pointing at nothing.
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
			assert.ok(redrawWrites.includes("\x1b_Ga=p,q=2"));
			assert.ok(!redrawWrites.includes("\x1b_Ga=T"));
			assert.ok(!redrawWrites.includes("\x1b[2J"));
			assert.ok(terminal.getViewport().some((line) => line.trimEnd() === "after"));
		} finally {
			tui?.stop();
			resetCapabilitiesCache();
		}
	});

	it("draws Kitty images after clearing the rows they cover", async () => {
		// Regression test for #11835: Orca's xterm.js image addon stores images in cells, so clearing
		// the covered rows after the placement erased all but the first image row.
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
			const lastCoveredRowIndex = writes.lastIndexOf("\x1b[4;1H");
			assert.ok(lastCoveredRowIndex >= 0 && transmitIndex > lastCoveredRowIndex);
			assert.ok(transmitIndex > writes.indexOf("after"));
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
			assert.ok(terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b_Ga=T")));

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
			assert.ok(redrawWrites.includes("\x1b_Ga=d,d=a,q=2\x1b\\"));
			assert.ok(placementIndex > redrawWrites.indexOf("changed"));
			assert.ok(!redrawWrites.includes("\x1b_Ga=T"));
			assert.ok(redrawWrites.length < 2000, `expected placement-only redraw, got ${redrawWrites.length} bytes`);
			assert.ok(terminal.getViewport().some((line) => line.trimEnd() === "changed"));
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
			assert.ok(terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b_Ga=T")));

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
			assert.ok(reentryWrites.includes("\x1b_Ga=p,q=2"));
			assert.ok(!reentryWrites.includes("\x1b_Ga=T"));
			assert.ok(!reentryWrites.includes(`\x1b_Ga=d,d=I,i=${imageId},q=2\x1b\\`));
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
			assert.ok(
				terminal.events.some(
					(event) => event.type === "write" && event.data.includes(`\x1b_Ga=d,d=I,i=${firstImageId},q=2\x1b\\`),
				),
			);

			const eventCount = terminal.events.length;
			tui.scrollToTop();
			await terminal.waitForRender();
			const reentryWrites = terminal.events
				.slice(eventCount)
				.filter((event): event is { type: "write"; data: string } => event.type === "write")
				.map((event) => event.data)
				.join("");
			assert.ok(reentryWrites.includes("\x1b_Ga=T"));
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
			assert.ok(
				terminal.events.some(
					(event) => event.type === "write" && event.data.includes(`\x1b_Ga=d,d=I,i=${firstImageId},q=2\x1b\\`),
				),
			);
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
			new Text(
				`${hyperlink("link", url)}\n\x1b]8;;${belUrl}\x07link\x1b]8;;\x07\n${hyperlink("🙂", emojiUrl)}`,
				0,
				0,
			),
		);
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;2;1M");
		terminal.sendInput("\x1b[<3;2;1m");
		await terminal.waitForRender();
		assert.deepStrictEqual(openedUrls, [url]);

		terminal.sendInput("\x1b[<0;2;2M");
		terminal.sendInput("\x1b[<0;2;2m");
		await terminal.waitForRender();
		assert.deepStrictEqual(openedUrls, [url, belUrl]);

		terminal.sendInput("\x1b[<0;2;3M");
		terminal.sendInput("\x1b[<0;2;3m");
		await terminal.waitForRender();
		assert.deepStrictEqual(openedUrls, [url, belUrl, emojiUrl]);

		terminal.sendInput("\x1b[<0;2;1M");
		terminal.sendInput("\x1b[<32;4;1M");
		terminal.sendInput("\x1b[<0;4;1m");
		await terminal.waitForRender();
		assert.deepStrictEqual(openedUrls, [url, belUrl, emojiUrl]);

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
		assert.ok(
			clipboardWrites.some((event) => event.type === "write" && event.data.includes(expectedClipboardSequence)),
			JSON.stringify(clipboardWrites),
		);
		assert.ok(terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b[7m")));
		assert.ok(
			terminal.events.some((event) => event.type === "write" && event.data.includes("al\x1b[0m\x1b[7mpha")),
			"selection inverse must be reapplied after a reset inside the selection",
		);
		assert.ok(terminal.getViewport().some((line) => line.includes("Copied!")));

		tui.stop();
	});

	it("keeps the selection highlight after a fake cursor cell", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text(`> ${renderFakeCursor("a")}bcd`, 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;6;1M");
		terminal.sendInput("\x1b[<3;6;1m");
		await terminal.waitForRender();

		assert.ok(
			terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b[27m\x1b[7mbcd")),
			"selection inverse must be reapplied after the fake cursor ends",
		);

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

		assert.deepStrictEqual(copied, ["alpha\nbeta"]);
		assert.ok(
			terminal.events.every((event) => event.type !== "write" || !event.data.includes("\x1b]52;c;")),
			"must not emit OSC 52 when a copySelection handler is provided",
		);
		assert.ok(terminal.getViewport().some((line) => line.includes("Copied!")));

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

		assert.deepStrictEqual(copied, []);
		assert.strictEqual(tui.hasActiveSelection(), true);
		assert.ok(terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b[7m")));
		assert.ok(terminal.getViewport().every((line) => !line.includes("Copied!")));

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

		assert.strictEqual(tui.hasActiveSelection(), false);
		assert.strictEqual(await tui.copyActiveSelectionToClipboard(), false);

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();

		assert.deepStrictEqual(copied, ["alpha\nbeta"]);
		assert.strictEqual(tui.hasActiveSelection(), true);

		copied.length = 0;
		assert.strictEqual(await tui.copyActiveSelectionToClipboard(), true);
		await terminal.waitForRender();

		assert.deepStrictEqual(copied, ["alpha\nbeta"]);
		assert.ok(terminal.getViewport().some((line) => line.includes("Copied!")));

		tui.stop();
	});

	it("lets go of a transcript it had a selection in once the selection is reset and the transcript is replaced", async () => {
		setFlagsFromString("--expose-gc");
		const gc = runInNewContext("gc") as (options: { execution: "async" }) => Promise<void>;
		const terminal = new VirtualTerminal(20, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, { copyOnSelect: false });
		tui.addLayoutEffect(() => {});
		const replaced = new WeakRef(showTranscript(tui, "alpha beta"));
		tui.start();
		await terminal.waitForRender();
		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;4;1M");
		terminal.sendInput("\x1b[<0;4;1m");
		tui.renderNow();
		assert.strictEqual(tui.hasActiveSelection(), true);

		tui.resetTextSelection();
		showTranscript(tui, "gamma");
		tui.renderNow();
		await gc({ execution: "async" });
		assert.strictEqual(replaced.deref(), undefined);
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

		assert.ok(terminal.getViewport().some((line) => line.includes("Copy failed")));
		assert.ok(
			terminal.events.every((event) => event.type !== "write" || !event.data.includes("\x1b]52;c;")),
			"must not emit OSC 52 when a copySelection handler is provided",
		);

		tui.stop();
	});

	it("flashes the copy labels the app gives at the time of the copy", async () => {
		for (const { copySelection, given, omitted } of [
			{ copySelection: undefined, given: "已复制", omitted: "Copied!" },
			{ copySelection: async () => true, given: "已复制", omitted: "Copied!" },
			{ copySelection: async () => false, given: "复制失败", omitted: "Copy failed" },
		]) {
			const terminal = new VirtualTerminal(40, 4);
			let labels: Partial<ScreenLabels> = { copied: "已复制", copyFailed: "复制失败" };
			const tui = new TuiAltScreen(terminal, undefined, undefined, { copySelection, labels: () => labels });
			tui.addChild(new Text("alpha", 0, 0));
			tui.start();
			await terminal.waitForRender();

			terminal.sendInput("\x1b[<0;1;1M");
			terminal.sendInput("\x1b[<32;4;1M");
			terminal.sendInput("\x1b[<0;4;1m");
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes(` ${given} `)));

			labels = {};
			await tui.copyActiveSelectionToClipboard();
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes(` ${omitted} `)));
			tui.stop();
		}
	});

	it("flashes a specific error returned by the injected copySelection handler", async () => {
		// Regression test for #9618.
		const terminal = new RecordingTerminal(80, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			copyOnSelect: false,
			copySelection: async () => "Clipboard unavailable: install wl-clipboard",
		});
		let flashDuration: number | undefined;
		const flash = tui.flash.bind(tui);
		tui.flash = (message, durationMs) => {
			flashDuration = durationMs;
			flash(message, durationMs);
		};
		tui.addChild(new Text("alpha\nbeta\ngamma\ndelta", 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();
		assert.strictEqual(await tui.copyActiveSelectionToClipboard(), false);
		await terminal.waitForRender();

		assert.ok(terminal.getViewport().some((line) => line.includes("Clipboard unavailable: install wl-clipboard")));
		assert.ok(terminal.getViewport().every((line) => !line.includes("Copy failed")));
		assert.strictEqual(flashDuration, 5000);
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

		assert.ok(terminal.events.some((event) => event.type === "write" && event.data.includes("foo\x1b[27m")));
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

			assert.deepStrictEqual(copied, [line]);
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

		assert.ok(terminal.events.some((event) => event.type === "write" && event.data.includes("foo  \x1b[27m")));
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
		assert.ok(terminal.events.some((event) => event.type === "write" && event.data.includes(alpha)));

		// A double-click drag includes each word touched, rather than partial words.
		terminal.sendInput("\x1b[<0;12;1M");
		terminal.sendInput("\x1b[<0;12;1m");
		terminal.sendInput("\x1b[<0;14;1M");
		terminal.sendInput("\x1b[<32;3;2M");
		terminal.sendInput("\x1b[<0;3;2m");
		await terminal.waitForRender();
		const words = `\x1b]52;c;${Buffer.from("beta\ngamma").toString("base64")}\x07`;
		assert.ok(terminal.events.some((event) => event.type === "write" && event.data.includes(words)));

		terminal.sendInput("\x1b[<0;7;2M");
		terminal.sendInput("\x1b[<0;7;2m");
		terminal.sendInput("\x1b[<0;9;2M");
		terminal.sendInput("\x1b[<0;9;2m");
		terminal.sendInput("\x1b[<0;11;2M");
		terminal.sendInput("\x1b[<0;11;2m");
		await terminal.waitForRender();
		const line = `\x1b]52;c;${Buffer.from("gamma delta").toString("base64")}\x07`;
		assert.ok(terminal.events.some((event) => event.type === "write" && event.data.includes(line)));

		tui.stop();
	});

	it("does not repaint idle or zero-width selections on focus loss", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text("alpha\nbeta\ngamma\ndelta", 0, 0));
		tui.start();
		await terminal.waitForRender();

		const writeCount = () => countNonMouseWrites(terminal);
		const clipboardWriteCount = () =>
			terminal.events.filter((event) => event.type === "write" && event.data.includes("\x1b]52;c;")).length;

		const idleWriteCount = writeCount();
		terminal.sendInput("\x1b[O");
		terminal.sendInput("\x1b[I");
		await terminal.waitForRender();
		assert.strictEqual(writeCount(), idleWriteCount);

		// A completed click leaves a zero-width anchor, but later orphaned drag/release events must not extend it.
		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<0;1;1m");
		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();
		assert.strictEqual(clipboardWriteCount(), 0);

		// Losing focus after a press without a drag cancels the press without repainting.
		terminal.sendInput("\x1b[<0;1;3M");
		await terminal.waitForRender();
		const pressedWriteCount = writeCount();
		terminal.sendInput("\x1b[O");
		terminal.sendInput("\x1b[I");
		await terminal.waitForRender();
		assert.strictEqual(writeCount(), pressedWriteCount);
		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();
		assert.strictEqual(clipboardWriteCount(), 0);
		assert.ok(terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b[?1004h")));

		tui.stop();
		assert.ok(terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b[?1004l")));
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
		assert.ok(focusLossWrites.includes("alpha"));
		assert.ok(focusLossWrites.includes("beta"));
		assert.ok(!focusLossWrites.includes("\x1b[7m"));

		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();
		assert.ok(terminal.events.every((event) => event.type !== "write" || !event.data.includes("\x1b]52;c;")));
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
		const completedWriteCount = countNonMouseWrites(terminal);
		terminal.sendInput("\x1b[O");
		terminal.sendInput("\x1b[I");
		await terminal.waitForRender();
		assert.strictEqual(countNonMouseWrites(terminal), completedWriteCount);

		const redrawEventCount = terminal.events.length;
		tui.renderNow(true);
		const redrawWrites = terminal.events
			.slice(redrawEventCount)
			.filter((event): event is { type: "write"; data: string } => event.type === "write")
			.map((event) => event.data)
			.join("");
		assert.ok(redrawWrites.includes("alpha"));
		assert.ok(redrawWrites.includes("beta"));
		assert.ok(redrawWrites.includes("\x1b[7m"));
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
		assert.ok(viewport[0]?.endsWith(" First "));
		assert.ok(viewport[1]?.endsWith(" Second "));

		await new Promise((resolve) => setTimeout(resolve, 100));
		await terminal.waitForRender();
		viewport = terminal.getViewport();
		assert.ok(viewport[0]?.endsWith(" Second "));
		assert.ok(!viewport.some((line) => line.includes("First")));

		tui.stop();
	});

	it("auto-scrolls and extends a drag selection held at the viewport edge", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text(Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		tui.start();
		await terminal.waitForRender();
		assert.strictEqual(tui.viewportTop, 6);

		terminal.sendInput("\x1b[<0;1;3M");
		terminal.sendInput("\x1b[<32;1;1M");
		await new Promise((resolve) => setTimeout(resolve, 130));
		await terminal.waitForRender();

		const selectionTop = tui.viewportTop;
		assert.ok(selectionTop < 6, `expected auto-scroll above row 6, got ${selectionTop}`);
		terminal.sendInput("\x1b[<0;1;1m");
		await terminal.waitForRender();

		const selectedLines = Array.from({ length: 8 - selectionTop }, (_, index) => `line ${selectionTop + index + 1}`);
		selectedLines.push("l");
		const expectedClipboardSequence = `\x1b]52;c;${Buffer.from(selectedLines.join("\n")).toString("base64")}\x07`;
		assert.ok(
			terminal.events.some((event) => event.type === "write" && event.data.includes(expectedClipboardSequence)),
			JSON.stringify(terminal.events.filter((event) => event.type === "write" && event.data.includes("\x1b]52;c;"))),
		);
		tui.stop();
	});

	it("keeps a held drag where it is while the wheel scrolls, and extends it to the pointer on the release", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const copied: string[] = [];
		const tui = new TuiAltScreen(terminal, undefined, undefined, {
			copySelection: async (text) => {
				copied.push(text);
				return true;
			},
		});
		showTranscript(tui, Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"));
		tui.start();
		await terminal.waitForRender();
		const highlighted = () =>
			Array.from({ length: 6 }, (_, y) =>
				Array.from({ length: 20 }, (_, x) => terminal.getCell(x, y))
					.filter((cell) => cell.inverse)
					.map((cell) => cell.chars)
					.join("")
					.trimEnd(),
			);

		terminal.sendInput("\x1b[<0;1;4M");
		terminal.sendInput("\x1b[<32;4;5M");
		terminal.sendInput("\x1b[<65;4;5M");
		terminal.sendInput("\x1b[<65;4;5M");
		await terminal.waitForRender();
		assert.deepStrictEqual(highlighted(), ["", "line 4", "line", "", "", ""]);

		terminal.sendInput("\x1b[<0;4;5m");
		await terminal.waitForRender();
		assert.deepStrictEqual(copied, ["line 4\nline 5\nline 6\nline"]);
		tui.stop();
	});

	it("keeps a press held through a report of the pointer moving with no button, until its release", async () => {
		const start = async (columns: number, rows: number, lines: readonly string[]) => {
			const terminal = new VirtualTerminal(columns, rows);
			const copied: string[] = [];
			const opened: string[] = [];
			const tui = new TuiAltScreen(terminal, undefined, undefined, {
				copySelection: async (text) => {
					copied.push(text);
					return true;
				},
				openUrl: (url) => opened.push(url),
			});
			showTranscript(tui, lines.join("\n"));
			tui.start();
			await terminal.waitForRender();
			const input = async (...sequences: string[]) => {
				for (const data of sequences) terminal.sendInput(data);
				await terminal.waitForRender();
			};
			const highlighted = () =>
				Array.from({ length: rows }, (_, y) =>
					Array.from({ length: columns }, (_, x) => terminal.getCell(x, y))
						.filter((cell) => cell.inverse)
						.map((cell) => cell.chars)
						.join("")
						.trimEnd(),
				);
			return { tui, copied, opened, input, highlighted };
		};
		const numbered = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}`);

		const drag = await start(20, 6, numbered(12));
		await drag.input("\x1b[<0;1;4M", "\x1b[<32;4;5M", "\x1b[<35;6;6M");
		assert.deepStrictEqual(drag.highlighted(), ["", "", "", "line 4", "line", ""]);
		await drag.input("\x1b[<65;6;6M", "\x1b[<65;6;6M");
		assert.deepStrictEqual(drag.highlighted(), ["", "line 4", "line", "", "", ""]);
		assert.deepStrictEqual(drag.copied, []);
		await drag.input("\x1b[<0;6;6m");
		assert.deepStrictEqual(drag.copied, ["line 4\nline 5\nline 6\nline 7\nline 8"]);
		drag.tui.stop();

		const link = await start(30, 4, [
			`read the ${hyperlink("docs", "https://example.com/docs")} first`,
			...numbered(8),
		]);
		await link.input("\x1b[<0;11;1M", "\x1b[<35;13;3M", "\x1b[<65;13;3M", "\x1b[<65;13;3M");
		assert.deepStrictEqual(link.highlighted(), ["", "", "", ""]);
		assert.deepStrictEqual([link.copied, link.opened], [[], []]);
		await link.input("\x1b[<0;13;3m");
		assert.deepStrictEqual([link.copied, link.opened], [["ocs first\nline 1\nline 2\nline 3\nline 4"], []]);
		link.tui.stop();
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
		assert.strictEqual(
			terminal.events.filter((event) => event.type === "write" && event.data.includes(wideSelection)).length,
			1,
		);

		terminal.sendInput("\x1b[<0;5;1M");
		terminal.sendInput("\x1b[<32;2;1M");
		terminal.sendInput("\x1b[<0;2;1m");
		await terminal.waitForRender();
		assert.strictEqual(
			terminal.events.filter((event) => event.type === "write" && event.data.includes(wideSelection)).length,
			2,
		);

		const combiningSelection = `\x1b]52;c;${Buffer.from("éZ").toString("base64")}\x07`;
		terminal.sendInput("\x1b[<0;6;1M");
		terminal.sendInput("\x1b[<32;7;1M");
		terminal.sendInput("\x1b[<0;7;1m");
		await terminal.waitForRender();
		assert.ok(terminal.events.some((event) => event.type === "write" && event.data.includes(combiningSelection)));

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
		assert.strictEqual(tui.viewportTop, 4);
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 5", "line 6", "line 7", "line 8"],
		);

		tui.stop();
	});

	it("scrolls up and down with Shift held as without it, and ignores sideways wheel events with Shift", async () => {
		const terminal = new VirtualTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text(Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		tui.start();
		await terminal.waitForRender();

		// Shift adds 4 to the button code: 68 and 69 turn the wheel up and down, 70 and 71 sideways; Alt adds 8.
		for (const button of [68, 68, 70, 71, 79]) terminal.sendInput(`\x1b[<${button};1;1M`);
		await terminal.waitForRender();
		assert.strictEqual(tui.viewportTop, 2);
		terminal.sendInput("\x1b[<69;1;1M");
		await terminal.waitForRender();
		assert.strictEqual(tui.viewportTop, 3);
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["line 4", "line 5", "line 6", "line 7"],
		);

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
		assert.strictEqual(clicks, 1);

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;4;2M");
		terminal.sendInput("\x1b[<0;4;2m");
		await terminal.waitForRender();
		assert.strictEqual(clicks, 1);
		assert.ok(terminal.events.some((event) => event.type === "write" && event.data.includes("\x1b]52;c;")));
		tui.stop();
	});

	// #10769
	it("scrolls the transcript on wheel input a focused overlay does not handle", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		const overlay = new InputOverlay();
		tui.start();
		await terminal.waitForRender();
		const topBefore = tui.viewportTop;
		tui.showOverlay(overlay, { anchor: "top-left", width: 10 });
		await terminal.waitForRender();
		assert.strictEqual(overlay.focused, true);

		terminal.sendInput("\x1b[<64;3;1M");
		await terminal.waitForRender();
		assert.ok(tui.viewportTop < topBefore);
		assert.deepStrictEqual(overlay.inputs, []);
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

		assert.deepStrictEqual(events, ["press", "drag", "release"]);
		assert.strictEqual(tui.getFocusedComponent(), component);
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
		assert.deepStrictEqual(clickCounts, [1, 2, 3]);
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
		const writesBeforeMotion = countNonMouseWrites(terminal);

		terminal.sendInput("\x1b[<35;1;1M");
		await terminal.waitForRender();
		assert.strictEqual(renderCount, renderedBeforeMotion);
		assert.strictEqual(countNonMouseWrites(terminal), writesBeforeMotion);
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
		assert.strictEqual(wheelEvents, 1);
		assert.strictEqual(tui.viewportTop, viewportTop);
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
		assert.ok(altScreenEnterIndex >= 0 && altScreenEnterIndex < startIndex);
		assert.ok(mouseDisableIndex >= 0 && mouseDisableIndex < stopIndex);
		assert.ok(mainScreenRestoreIndex > stopIndex);

		const restoreEvent = terminal.events[mainScreenRestoreIndex];
		assert.strictEqual(restoreEvent?.type, "write");
		if (restoreEvent?.type === "write") {
			assert.ok(restoreEvent.data.includes("first"));
			assert.ok(restoreEvent.data.includes("second"));
			assert.ok(restoreEvent.data.includes("third"));
			assert.ok(restoreEvent.data.includes("fourth"));
			assert.ok(restoreEvent.data.includes("fifth"));
			assert.ok(restoreEvent.data.includes("sixth"));
			assert.ok(restoreEvent.data.indexOf("first") < restoreEvent.data.indexOf("sixth"));
		}
	});

	it("gives viewport keys to a focused overlay", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text(Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0));
		const overlay = new InputOverlay();
		tui.start();
		await terminal.waitForRender();
		const topBefore = tui.viewportTop;
		const handle = tui.showOverlay(overlay);
		await terminal.waitForRender();
		assert.strictEqual(overlay.focused, true);

		const keys = ["\x1b[5~", "\x1b[6~", "\x1bOH", "\x1bOF"];
		for (const key of keys) terminal.sendInput(key);
		await terminal.waitForRender();

		assert.deepStrictEqual(overlay.inputs, keys);
		assert.strictEqual(tui.viewportTop, topBefore);

		handle.hide();
		await terminal.waitForRender();
		terminal.sendInput("\x1b[5~");
		await terminal.waitForRender();
		assert.ok(tui.viewportTop < topBefore);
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
		assert.strictEqual(nonCapturing.focused, false);
		assert.strictEqual(unfocused.focused, false);

		terminal.sendInput("\x1b[5~");
		terminal.sendInput("\x1b[<64;10;3M");
		await terminal.waitForRender();
		assert.ok(tui.viewportTop < topBefore);
		assert.deepStrictEqual(nonCapturing.inputs, []);
		assert.deepStrictEqual(unfocused.inputs, []);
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
		assert.ok(terminal.getViewport().some((line) => line.includes("↑ ↓")));

		terminal.sendInput("\x1b[5~");
		terminal.sendInput("\x1b[<64;1;4M");
		await terminal.waitForRender();
		assert.ok(tui.viewportTop < topBefore);
		assert.ok(terminal.getViewport().some((line) => line.includes("↑ ↓")));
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
		assert.strictEqual(list.getSelectedItem()?.value, "item-3");
		assert.strictEqual(tui.viewportTop, topBefore);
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
		await Promise.resolve();
		await Promise.resolve();
		await terminal.waitForRender();
		assert.strictEqual(editor.isShowingAutocomplete(), true);
		const topWithMenu = tui.viewportTop;
		terminal.sendInput("\x1b[6~"); // PageDown pages the menu
		await terminal.waitForRender();
		assert.strictEqual(tui.viewportTop, topWithMenu);

		terminal.sendInput("\r");
		await terminal.waitForRender();
		assert.strictEqual(submitted, "/command-5");
		assert.strictEqual(editor.isShowingAutocomplete(), false);
		const topWithoutMenu = tui.viewportTop;
		terminal.sendInput("\x1b[5~"); // PageUp scrolls the transcript again
		await terminal.waitForRender();
		assert.ok(tui.viewportTop < topWithoutMenu);
		tui.stop();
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
		assert.deepStrictEqual(takeover.inputs, ["\x06"]);
		assert.ok(!terminal.getViewport().some((line) => line.includes("Find in transcript")));

		tui.openSearch("alpha");
		await terminal.waitForRender();
		assert.ok(!terminal.getViewport().some((line) => line.includes("Find in transcript")));
		assert.ok(!terminal.getViewport().some((line) => line.includes("No matches")));

		const shortScrollView = new ScrollView(new Text("short alpha line", 0, 0), { primary: true });
		tui.setLayoutRoot(new VStack([{ component: shortScrollView, basis: 0, grow: 1 }]));
		await terminal.waitForRender();
		assert.strictEqual(shortScrollView.canScroll, false);

		terminal.sendInput("\x06");
		await terminal.waitForRender();
		assert.ok(terminal.getViewport().some((line) => line.includes("Find in transcript")));
		tui.stop();
	});

	it("opens search via openSearch and Ctrl+F before the first frame, after setLayoutRoot, and after requestRender(true)", async () => {
		const terminal = new VirtualTerminal(70, 8);
		const tui = new TuiAltScreen(terminal);
		const scrollView = new ScrollView(new Text("alpha one\nbeta\nalpha two", 0, 0), { primary: true });
		const root = new VStack([{ component: scrollView, basis: 0, grow: 1 }]);
		tui.setLayoutRoot(root);

		tui.openSearch("alpha");
		assert.strictEqual(tui.hasOverlay(), false);

		tui.start();
		try {
			tui.openSearch("alpha");
			assert.strictEqual(tui.hasOverlay(), true);
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes("alpha") && line.includes("1/2")));

			terminal.sendInput("\x1b");
			await terminal.waitForRender();
			assert.strictEqual(tui.hasOverlay(), false);

			tui.requestRender(true);
			terminal.sendInput("\x06");
			assert.strictEqual(tui.hasOverlay(), true);
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes("Find in transcript")));

			terminal.sendInput("\x1b[102;5:3u");
			assert.strictEqual(tui.hasOverlay(), true);

			terminal.sendInput("\x1b");
			await terminal.waitForRender();
			assert.strictEqual(tui.hasOverlay(), false);

			const takeover = new InputOverlay();
			tui.setLayoutRoot(takeover);
			tui.setFocus(takeover);
			terminal.sendInput("\x06");
			assert.strictEqual(tui.hasOverlay(), false);
			assert.deepStrictEqual(takeover.inputs, ["\x06"]);

			const replacement = new VStack([
				{ component: new ScrollView(new Text("gamma match", 0, 0), { primary: true }), basis: 0, grow: 1 },
			]);
			tui.setLayoutRoot(replacement);
			tui.openSearch("gamma");
			assert.strictEqual(tui.hasOverlay(), true);
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes("gamma") && line.includes("1/1")));
		} finally {
			tui.stop();
		}

		tui.openSearch("alpha");
		assert.strictEqual(tui.hasOverlay(), false);
	});

	it("preserves scroll anchor when updating an open search right after requestRender(true)", async () => {
		const terminal = new VirtualTerminal(70, 6);
		const tui = new TuiAltScreen(terminal);
		const lines = Array.from({ length: 20 }, (_, index) =>
			index === 0 || index === 18 ? `line ${index + 1} beta target` : `line ${index + 1} filler`,
		);
		const scrollView = new ScrollView(new Text(lines.join("\n"), 0, 0), { primary: true });
		tui.setLayoutRoot(new VStack([{ component: scrollView, basis: 0, grow: 1 }]));
		tui.start();
		try {
			await terminal.waitForRender();
			scrollView.scrollTo(15);
			tui.openSearch("filler");
			await terminal.waitForRender();
			assert.strictEqual(tui.hasOverlay(), true);

			tui.requestRender(true);
			tui.openSearch("beta");
			await terminal.waitForRender();
			assert.ok(terminal.getViewport().some((line) => line.includes("beta") && line.includes("2/2")));
		} finally {
			tui.stop();
		}

		const abortTerminal = new VirtualTerminal(70, 6);
		const abortTui = new TuiAltScreen(abortTerminal);
		abortTui.setLayoutRoot(
			new VStack([{ component: new ScrollView(new Text("alpha\nbeta", 0, 0), { primary: true }), basis: 0, grow: 1 }]),
		);
		let closeDuringEffect = false;
		abortTui.addLayoutEffect(() => {
			if (!closeDuringEffect) return;
			closeDuringEffect = false;
			abortTerminal.sendInput("\x1b");
		});
		abortTui.start();
		try {
			await abortTerminal.waitForRender();
			abortTui.openSearch("alpha");
			await abortTerminal.waitForRender();
			assert.strictEqual(abortTui.hasOverlay(), true);

			closeDuringEffect = true;
			abortTui.requestRender(true);
			abortTui.openSearch("beta");
			assert.strictEqual(abortTui.hasOverlay(), false);
			await abortTerminal.waitForRender();
			assert.ok(!abortTerminal.getViewport().some((line) => line.includes("beta") && line.includes("1/1")));
		} finally {
			abortTui.stop();
		}
	});

	it("does not render on a Ctrl+F release before the first frame and handles layout effects during search layout", async () => {
		const terminal = new RecordingTerminal(60, 8);
		const tui = new TuiAltScreen(terminal);
		const scrollView = new ScrollView(new Text("alpha line", 0, 0), { primary: true });
		tui.setLayoutRoot(new VStack([{ component: scrollView, basis: 0, grow: 1 }]));
		tui.start();
		try {
			const writesBeforeRelease = countNonMouseWrites(terminal);
			terminal.sendInput("\x1b[102;5:3u");
			assert.strictEqual(countNonMouseWrites(terminal), writesBeforeRelease);
			assert.strictEqual(tui.hasOverlay(), false);
		} finally {
			tui.stop();
		}

		const stoppingTerminal = new VirtualTerminal(60, 8);
		const stoppingTui = new TuiAltScreen(stoppingTerminal);
		stoppingTui.setLayoutRoot(
			new VStack([{ component: new ScrollView(new Text("alpha", 0, 0), { primary: true }), basis: 0, grow: 1 }]),
		);
		stoppingTui.addLayoutEffect(() => {
			stoppingTui.stop();
		});
		stoppingTui.start();
		try {
			stoppingTui.openSearch("alpha");
			assert.strictEqual(stoppingTui.hasOverlay(), false);
		} finally {
			stoppingTui.stop();
		}

		const reentrantTerminal = new RecordingTerminal(70, 8);
		const reentrantTui = new TuiAltScreen(reentrantTerminal);
		reentrantTui.setLayoutRoot(
			new VStack([{ component: new ScrollView(new Text("alpha beta", 0, 0), { primary: true }), basis: 0, grow: 1 }]),
		);
		let openedFromEffect = false;
		reentrantTui.addLayoutEffect(() => {
			if (openedFromEffect) return;
			openedFromEffect = true;
			reentrantTui.openSearch("beta");
		});
		reentrantTui.start();
		try {
			reentrantTerminal.sendInput("\x06");
			assert.strictEqual(reentrantTui.hasOverlay(), true);
			const writesAfterCtrlF = countNonMouseWrites(reentrantTerminal);
			await new Promise<void>((resolve) => process.nextTick(resolve));
			assert.strictEqual(countNonMouseWrites(reentrantTerminal), writesAfterCtrlF);
			await reentrantTerminal.flush();
			assert.ok(reentrantTerminal.getViewport().some((line) => line.includes("beta") && line.includes("1/1")));
		} finally {
			reentrantTui.stop();
		}

		const swapTerminal = new RecordingTerminal(70, 8);
		const swapTui = new TuiAltScreen(swapTerminal);
		const firstRoot = new VStack([
			{ component: new ScrollView(new Text("first", 0, 0), { primary: true }), basis: 0, grow: 1 },
		]);
		const secondRoot = new VStack([
			{ component: new ScrollView(new Text("second", 0, 0), { primary: true }), basis: 0, grow: 1 },
		]);
		swapTui.setLayoutRoot(firstRoot);
		let swappedInEffect = false;
		swapTui.addLayoutEffect(() => {
			if (swappedInEffect) return;
			swappedInEffect = true;
			swapTui.setLayoutRoot(secondRoot);
			swapTui.openSearch("second");
		});
		swapTui.start();
		try {
			const writesBeforeFirstRender = countNonMouseWrites(swapTerminal);
			swapTui.renderNow();
			assert.strictEqual(countNonMouseWrites(swapTerminal), writesBeforeFirstRender + 1);
			assert.strictEqual(swapTui.hasOverlay(), false);
		} finally {
			swapTui.stop();
		}
	});

	it("opens and closes search with Kitty Ctrl+F when Caps Lock is active", async () => {
		const terminal = new VirtualTerminal(60, 8);
		const tui = new TuiAltScreen(terminal);
		tui.addChild(new Text("alpha\nbeta", 0, 0));
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[70;69u");
		await terminal.waitForRender();
		assert.ok(terminal.getViewport().some((line) => line.includes("Find in transcript")));

		terminal.sendInput("\x1b[70;69u");
		await terminal.waitForRender();
		assert.ok(!terminal.getViewport().some((line) => line.includes("Find in transcript")));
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
		assert.strictEqual(editor.focused, false);
		assert.ok(terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next")));

		const wheelStripRow = terminal.getViewport().findIndex((line) => line.includes("wheel strip"));
		assert.ok(wheelStripRow >= 0);
		terminal.sendInput(`\x1b[<64;3;${wheelStripRow + 1}M`);
		terminal.sendInput("\x1b[<64;5;3M");
		terminal.sendInput("\x1b[<0;2;2M");
		terminal.sendInput("\x1b[<32;6;2M");
		terminal.sendInput("\x1b[<0;6;2m");
		await terminal.waitForRender();
		assert.ok(terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next")));
		assert.notStrictEqual(tui.getFocusedComponent(), wheelFocusRegion);

		const searchRow = terminal.getViewport().findIndex((line) => line.includes("alpha") && line.includes("/20"));
		assert.ok(searchRow >= 0);
		const searchCol = terminal.getViewport()[searchRow]!.indexOf("alpha") + 1;
		terminal.sendInput(`\x1b[<0;${searchCol};${searchRow + 1}M`);
		terminal.sendInput(`\x1b[<0;${searchCol};${searchRow + 1}m`);
		terminal.sendInput("x");
		await terminal.waitForRender();
		assert.ok(terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next")));
		assert.strictEqual(editor.getText(), "");

		const editorRow = wheelStripRow + 3;
		terminal.sendInput(`\x1b[<0;5;${editorRow}M`);
		terminal.sendInput(`\x1b[<0;5;${editorRow}m`);
		await terminal.waitForRender();
		assert.ok(!terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next")));
		assert.strictEqual(editor.focused, true);
		assert.strictEqual(tui.getFocusedComponent(), editor);

		terminal.sendInput("hello");
		await terminal.waitForRender();
		assert.strictEqual(editor.getText(), "hello");
		assert.ok(!terminal.getViewport().some((line) => line.includes("↑ Previous · ↓ Next")));

		terminal.sendInput(`\x1b[<64;3;${wheelStripRow + 1}M`);
		await terminal.waitForRender();
		assert.strictEqual(tui.getFocusedComponent(), wheelFocusRegion);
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
		assert.strictEqual(primary.scrollTop, 4);
		assert.strictEqual(dockScroll.scrollTop, 0);

		terminal.sendInput("\x1b[<64;2;5M");
		terminal.sendInput("\x1b[<64;2;5M");
		await terminal.waitForRender();
		assert.strictEqual(primary.scrollTop, 4);
		assert.strictEqual(dockScroll.scrollTop, 0);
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

		assert.deepStrictEqual(clicks, [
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
		assert.strictEqual(copied, "alpha\nbeta");

		terminal.sendInput("\x1b[<65;2;4M");
		terminal.sendInput("\x1b[<65;1;3M");
		terminal.sendInput("\x1b[<65;1;3M");
		await terminal.waitForRender();
		assert.strictEqual(scrollView.scrollTop, 2);
		assert.strictEqual(primary.scrollTop, 0);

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
		assert.strictEqual(narrow.getViewport()[0]?.replace(/\x1b\[[0-9;]*m/g, "").trimEnd(), "│OK");
		narrowTui.stop();
		tui.stop();
	});
});

describe("TuiAltScreen frames", () => {
	const writesOf = (terminal: RecordingTerminal) =>
		terminal.events.flatMap((event) => (event.type === "write" ? [event.data] : []));

	it("writes over a changed row, and erases only past its end", async () => {
		const terminal = new RecordingTerminal(10, 3);
		const tui = new TuiAltScreen(terminal);
		const text = new Text("0123456789\na longer", 0, 0);
		tui.setLayoutRoot(text);
		tui.start();
		await terminal.waitForRender();
		text.setText("9876543210\nshort");
		tui.requestRender();
		await terminal.waitForRender();
		const frame = writesOf(terminal).at(-1)!;
		assert.ok(!frame.includes("\x1b[2K"), JSON.stringify(frame));
		assert.deepStrictEqual(
			terminal.getViewport().map((line) => line.trimEnd()),
			["9876543210", "short", ""],
		);
		tui.stop();
	});

	it("writes nothing for a frame that shows what the last one did", async () => {
		const terminal = new RecordingTerminal(20, 3);
		const tui = new TuiAltScreen(terminal);
		const text = new Text("one", 0, 0);
		tui.setLayoutRoot(text);
		tui.start();
		await terminal.waitForRender();
		const written = terminal.events.length;
		tui.requestRender();
		await terminal.waitForRender();
		assert.strictEqual(terminal.events.length, written);
		text.setText("two");
		tui.requestRender();
		await terminal.waitForRender();
		assert.strictEqual(terminal.events.length, written + 1);
		tui.stop();
	});

	it("draws every row again when the terminal was another size for a moment", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const tui = new TuiAltScreen(terminal);
		tui.setLayoutRoot(new Text("one\ntwo", 0, 0));
		tui.start();
		await terminal.waitForRender();
		for (const [columns, rows] of [[10, 4], [20, 2]] as const) {
			const redraws = tui.fullRedraws;
			terminal.resize(columns, rows);
			terminal.resize(20, 4);
			await terminal.waitForRender();
			assert.strictEqual(tui.fullRedraws, redraws + 1);
			assert.deepStrictEqual(
				terminal.getViewport().map((line) => line.trimEnd()),
				["one", "two", "", ""],
			);
		}
		tui.stop();
	});
});

describe("TuiAltScreen wheel gestures", () => {
	it("keeps scrolling the view a gesture scrolled first, though another slides under the pointer", async (t) => {
		let now = 1000;
		t.mock.method(performance, "now", () => now);
		const terminal = new VirtualTerminal(20, 4);
		const tui = new TuiAltScreen(terminal, undefined, undefined, { wheelScrollLines: 1 });
		const numbered = (name: string, count: number) =>
			new Text(Array.from({ length: count }, (_, index) => `${name}${index}`).join("\n"), 0, 0);
		const inner = new ScrollView(numbered("i", 9));
		const outer = new ScrollView(new VStack([numbered("head", 2), { component: inner, basis: 3 }, numbered("tail", 12)]), {
			primary: true,
		});
		tui.setLayoutRoot(outer);
		tui.start();
		await terminal.waitForRender();
		const wheel = async (after: number, button = 65, row = 1) => {
			now += after;
			terminal.sendInput(`\x1b[<${button};1;${row}M`);
			tui.renderNow();
			await terminal.flush();
			return [outer.scrollTop, inner.scrollTop];
		};

		// The third turn finds the inner view under the pointer.
		assert.deepStrictEqual(await wheel(0), [1, 0]);
		assert.deepStrictEqual(await wheel(100), [2, 0]);
		assert.deepStrictEqual(await wheel(200), [3, 0]);
		// A pause, another cell and another direction each start a gesture with what is under the pointer.
		assert.deepStrictEqual(await wheel(201), [3, 1]);
		assert.deepStrictEqual(await wheel(16), [3, 2]);
		assert.deepStrictEqual(await wheel(16, 65, 4), [4, 2]);
		assert.deepStrictEqual(await wheel(16, 65, 1), [4, 3]);
		assert.deepStrictEqual(await wheel(16, 64, 1), [4, 2]);
		// The view under the pointer takes over once the one that scrolls is at its end.
		outer.scrollTo(1);
		inner.scrollTo(3);
		tui.renderNow();
		assert.deepStrictEqual(await wheel(500, 64, 1), [0, 3]);
		assert.deepStrictEqual(await wheel(16, 64, 1), [0, 3]);
		tui.stop();
	});
});
