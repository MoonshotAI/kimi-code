import assert from "node:assert";
import { after, before, describe, it } from "node:test";
import { Box } from "../src/components/box.ts";
import { HStack } from "../src/components/h-stack.ts";
import { MouseRegion } from "../src/components/mouse-region.ts";
import { ScrollView } from "../src/components/scroll-view.ts";
import { Text } from "../src/components/text.ts";
import { VStack } from "../src/components/v-stack.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import type { Component, TuiMouseEvent, TuiMouseEventResult } from "../src/tui.ts";
import { type AltScreenTuiBase, TuiAltScreen } from "../src/tui-alt-screen.ts";
import { TuiDomScreen, type TuiDomScreenOptions } from "../src/tui-dom-screen.ts";
import { RecordingTerminal } from "./test-tui.ts";
import type { VirtualTerminalCell } from "./virtual-terminal.ts";

const COLUMNS = 40;
const ROWS = 16;
const OSC133 = "\x1b]133;A\x07";

const KEYS = {
	pageUp: "\x1b[5~",
	pageDown: "\x1b[6~",
	top: "\x1b[1;5H",
	bottom: "\x1b[1;5F",
	search: "\x06",
	up: "\x1b[A",
	down: "\x1b[B",
	enter: "\r",
	escape: "\x1b",
};

/** SGR mouse reports, at 1-based screen coordinates. */
const press = (x: number, y: number, button = 0) => `\x1b[<${button};${x};${y}M`;
const release = (x: number, y: number, button = 0) => `\x1b[<${button};${x};${y}m`;
const drag = (x: number, y: number) => `\x1b[<32;${x};${y}M`;
const move = (x: number, y: number) => `\x1b[<35;${x};${y}M`;
const wheel = (direction: "up" | "down", x: number, y: number, alt = false) =>
	`\x1b[<${(direction === "up" ? 64 : 65) + (alt ? 8 : 0)};${x};${y}M`;

function link(url: string, text: string): string {
	return `\x1b]8;;${url}\x07${text}\x1b]8;;\x07`;
}

function transcriptText(turns: number): string {
	const lines: string[] = [];
	for (let turn = 1; turn <= turns; turn++) {
		lines.push(`${OSC133}> prompt ${turn}`);
		lines.push(`answer ${turn}: alpha beta-gamma /usr/bin`);
		lines.push(`see ${link(`https://example.com/${turn}`, `example ${turn}`)} 中文字`);
		lines.push(`\x1b[32mstatus ${turn}\x1b[39m done`);
	}
	return lines.join("\n");
}

class Slider implements Component {
	private readonly log: string[];
	private value = 0;

	constructor(log: string[]) {
		this.log = log;
	}

	render(width: number): string[] {
		return [`slider ${"=".repeat(Math.min(this.value, Math.max(0, width - 7)))}`];
	}

	invalidate(): void {}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult {
		this.log.push(`slider ${event.type} ${event.x},${event.y}`);
		if (event.type === "press") return { capture: true, focus: true };
		if (event.type === "drag") this.value = Math.max(0, event.x);
		return { handled: true };
	}
}

interface Fixture {
	readonly root: Component;
	readonly transcript: Text;
	readonly slider: Slider;
	readonly mouse: string[];
}

function buildFixture(): Fixture {
	const mouse: string[] = [];
	const button = new MouseRegion(new Text("[ok]", 0, 0), (event) => {
		mouse.push(`button ${event.type} ${event.clickCount ?? 0}`);
		return event.type === "press" || event.type === "click" ? { handled: true } : undefined;
	});
	const slider = new Slider(mouse);
	const transcript = new Text(transcriptText(8), 0, 0);
	const log = new Box({ border: true, title: " log ", padding: { left: 1 } });
	const logLines = Array.from({ length: 12 }, (_, index) => `log ${index + 1}`);
	log.addChild(new ScrollView(new Text(logLines.join("\n"), 0, 0), { scrollbar: "always" }));
	const header = new HStack([
		{ component: button, basis: 5, shrink: 0 },
		{ component: slider, basis: 0, grow: 1 },
	]);
	const view = new ScrollView(transcript, {
		follow: "end",
		primary: true,
		scrollbar: "auto",
		scrollbarHideDelayMs: 60_000,
	});
	const root = new VStack([
		{ component: header, basis: 1, shrink: 0 },
		{ component: view, basis: 0, grow: 1, minSize: 1 },
		{ component: log, basis: 5, shrink: 0 },
		{ component: new Text("footer", 0, 0), basis: 1, shrink: 0 },
	]);
	return { root, transcript, slider, mouse };
}

interface Records {
	readonly copied: string[];
	readonly urls: string[];
	pastes: number;
	readonly pendingCopies: (() => void)[];
}

interface Side {
	readonly terminal: RecordingTerminal;
	readonly tui: AltScreenTuiBase;
	readonly fixture: Fixture;
	readonly records: Records;
}

function createSide(host: "alt" | "dom", injectCopy: boolean): Side {
	const records: Records = { copied: [], urls: [], pastes: 0, pendingCopies: [] };
	const options: TuiDomScreenOptions = {
		openUrl: (url) => records.urls.push(url),
		onRightClickPaste: () => {
			records.pastes += 1;
		},
		scrollToEndIndicator: () => "\x1b[7m ↓ Jump to end \x1b[27m",
		wheelScrollLines: 3,
	};
	if (injectCopy) {
		options.copySelection = (text) => {
			records.copied.push(text);
			return new Promise((resolve) => records.pendingCopies.push(() => resolve(true)));
		};
	}
	const terminal = new RecordingTerminal(COLUMNS, ROWS, { matchVisibleWidth: true });
	const tui =
		host === "alt" ? new TuiAltScreen(terminal, undefined, undefined, options) : new TuiDomScreen(terminal, options);
	const fixture = buildFixture();
	tui.setLayoutRoot(fixture.root);
	tui.start();
	return { terminal, tui, fixture, records };
}

function screenOf(side: Side): string[] {
	return side.terminal.getViewport().map((line) => line.trimEnd());
}

function cellsOf(side: Side, row: number): VirtualTerminalCell[] {
	return Array.from({ length: COLUMNS }, (_, column) => side.terminal.getCell(column, row));
}

function cursorOf(side: Side): { position: { x: number; y: number } | undefined; visible: boolean } {
	for (let index = side.terminal.writes.length - 1; index >= 0; index--) {
		const match = /(\x1b\[\d+;\d+H)?\x1b\[\?25([hl])\x1b\[\?2026l$/.exec(side.terminal.writes[index] ?? "");
		if (!match) continue;
		return {
			position: match[1] === undefined ? undefined : side.terminal.getCursorPosition(),
			visible: match[2] === "h",
		};
	}
	return { position: undefined, visible: false };
}

function observe(side: Side): Record<string, unknown> {
	const { tui, fixture, records } = side;
	const focused = tui.getFocusedComponent();
	return {
		copied: records.copied,
		urls: records.urls,
		pastes: records.pastes,
		clipboardWrites: side.terminal.writes.flatMap((write) =>
			[...write.matchAll(/\x1b\]52;c;([^\x07]*)\x07/g)].map((match) => match[1]),
		),
		mouse: fixture.mouse,
		viewportTop: tui.viewportTop,
		following: tui.isFollowingOutput,
		selection: tui.hasActiveSelection(),
		focus: focused === null ? "none" : focused === fixture.slider ? "slider" : "other",
	};
}

function locate(side: Side, text: string): { x: number; y: number } {
	for (let row = 0; row < ROWS; row++) {
		const chars = cellsOf(side, row).map((cell) => cell.chars);
		for (let column = 0; column < COLUMNS; column++) {
			if (chars.slice(column, column + text.length).join("") === text) return { x: column + 1, y: row + 1 };
		}
	}
	throw new Error(`"${text}" is not on screen`);
}

class Pair {
	readonly alt: Side;
	readonly dom: Side;

	constructor(injectCopy = true) {
		this.alt = createSide("alt", injectCopy);
		this.dom = createSide("dom", injectCopy);
	}

	private get sides(): readonly Side[] {
		return [this.alt, this.dom];
	}

	async step(where: string, act: (side: Side) => void): Promise<void> {
		for (const side of this.sides) act(side);
		await this.settle();
		this.compare(where);
	}

	input(where: string, ...sequences: string[]): Promise<void> {
		return this.step(where, (side) => {
			for (const data of sequences) side.terminal.sendInput(data);
		});
	}

	async until(where: string, done: (screen: string[]) => boolean): Promise<void> {
		for (let frame = 0; frame < 200 && !this.sides.every((side) => done(screenOf(side))); frame++) {
			await Promise.all(this.sides.map((side) => side.terminal.waitForRender()));
		}
		assert.ok(
			this.sides.every((side) => done(screenOf(side))),
			`${where}: never happened`,
		);
		await this.settle();
		this.compare(where);
	}

	stop(): void {
		for (const side of this.sides) side.tui.stop();
	}

	private async settle(): Promise<void> {
		await Promise.all(this.sides.map((side) => side.terminal.waitForRender()));
		for (const side of this.sides) side.tui.renderNow();
		await Promise.all(this.sides.map((side) => side.terminal.flush()));
	}

	private compare(where: string): void {
		const { alt, dom } = this;
		assert.deepStrictEqual(screenOf(dom), screenOf(alt), `${where}: screen`);
		for (let row = 0; row < ROWS; row++) {
			assert.deepStrictEqual(cellsOf(dom, row), cellsOf(alt, row), `${where}: cells of row ${row}`);
		}
		assert.deepStrictEqual(cursorOf(dom), cursorOf(alt), `${where}: cursor`);
		assert.deepStrictEqual(observe(dom), observe(alt), `${where}: callbacks and state`);
	}
}

describe("TuiDomScreen interaction", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("scrolls with page keys and the wheel as TuiAltScreen does", async () => {
		const pair = new Pair();
		try {
			await pair.step("first frame", () => {});
			assert.strictEqual(pair.alt.tui.viewportTop, 23);
			await pair.input("page up", KEYS.pageUp);
			await pair.input("page up again", KEYS.pageUp);
			assert.strictEqual(pair.alt.tui.viewportTop, 13);
			await pair.input("page down", KEYS.pageDown);
			await pair.input("top", KEYS.top);
			assert.strictEqual(pair.alt.tui.viewportTop, 0);
			await pair.input("bottom", KEYS.bottom);
			assert.strictEqual(pair.alt.tui.isFollowingOutput, true);

			await pair.input("wheel up", wheel("up", 5, 5));
			assert.strictEqual(pair.alt.tui.viewportTop, 20);
			await pair.input("wheel up with Alt", wheel("up", 5, 5, true));
			assert.strictEqual(pair.alt.tui.viewportTop, 5);
			await pair.input("wheel down", wheel("down", 5, 5));
			await pair.input("wheel down over the log", wheel("down", 5, 12), wheel("down", 5, 12));
			await pair.input("wheel up over the log past its top", ...Array.from({ length: 4 }, () => wheel("up", 5, 12)));
			await pair.step("one line per wheel event", (side) => side.tui.setWheelScrollLines(1));
			await pair.input("wheel up by one line", wheel("up", 5, 5));
		} finally {
			pair.stop();
		}
	});

	it("hovers and drags scrollbars and jumps to the end as TuiAltScreen does", async () => {
		const pair = new Pair();
		try {
			await pair.step("first frame", () => {});
			await pair.input("wheel up", wheel("up", 5, 5), wheel("up", 5, 5));
			assert.ok(screenOf(pair.alt).some((line) => line.includes("Jump to end")));

			await pair.input("hover the transcript scrollbar", move(40, 4));
			await pair.input("leave the transcript scrollbar", move(10, 4));
			const jump = locate(pair.alt, "Jump");
			await pair.input("click Jump to end", press(jump.x, jump.y), release(jump.x, jump.y));
			assert.strictEqual(pair.alt.tui.isFollowingOutput, true);

			await pair.input("wheel up again", wheel("up", 5, 5));
			await pair.input("press the transcript scrollbar track", press(40, 3));
			await pair.input("drag the transcript scrollbar", drag(40, 5));
			await pair.input("release the transcript scrollbar", release(40, 5));
			await pair.input("press the log scrollbar", press(39, 12));
			await pair.input("drag the log scrollbar", drag(39, 14));
			await pair.input("release the log scrollbar", release(39, 14));
		} finally {
			pair.stop();
		}
	});

	it("selects text, keeps the selection across frames and copies it as TuiAltScreen does", async () => {
		const pair = new Pair();
		try {
			await pair.step("first frame", () => {});
			await pair.input("wheel up", wheel("up", 5, 5));

			await pair.input("press to select", press(3, 3));
			await pair.input("drag to select", drag(12, 5));
			await pair.input("release to copy", release(12, 5));
			assert.strictEqual(pair.alt.records.copied.length, 1);
			await pair.step("content changes below the selection", (side) => {
				side.fixture.transcript.setText(transcriptText(9));
				side.tui.requestRender();
			});
			await pair.input("wheel down under the selection", wheel("down", 5, 5));

			const word = locate(pair.alt, "alpha");
			const twice = [1, 2].flatMap(() => [press(word.x + 1, word.y), release(word.x + 1, word.y)]);
			await pair.input("double-click a word", ...twice);
			assert.strictEqual(pair.alt.records.copied.at(-1), "alpha");
			const status = locate(pair.alt, "status");
			const thrice = [1, 2, 3].flatMap(() => [press(status.x, status.y), release(status.x, status.y)]);
			await pair.input("triple-click a line", ...thrice);
			assert.match(pair.alt.records.copied.at(-1) ?? "", /^status \d done$/);

			await pair.step("stop copying on select", (side) => side.tui.setCopyOnSelect(false));
			const copies = pair.alt.records.copied.length;
			await pair.input("select without copying", press(3, 4), drag(20, 6), release(20, 6));
			assert.strictEqual(pair.alt.records.copied.length, copies);
			await pair.step("copy the selection", (side) => void side.tui.copyActiveSelectionToClipboard());
			assert.strictEqual(pair.alt.records.copied.length, copies + 1);
		} finally {
			pair.stop();
		}
	});

	it("copies a selection with OSC 52 without a copySelection handler, and tells nothing of it", async () => {
		const dom = createSide("dom", false);
		try {
			dom.tui.renderNow();
			dom.terminal.sendInput(press(3, 3));
			dom.terminal.sendInput(drag(12, 5));
			dom.terminal.sendInput(release(12, 5));
			dom.tui.renderNow();
			await dom.terminal.flush();
			assert.deepStrictEqual(observe(dom).clipboardWrites, [
				Buffer.from("prompt 7\nanswer 7: alpha beta-gamma /usr/bin\nsee example").toString("base64"),
			]);
			assert.ok(!screenOf(dom).some((line) => line.includes("Copied!")));
		} finally {
			dom.tui.stop();
		}
	});

	it("tells nothing of a copy the copySelection handler finished or failed", async () => {
		const terminal = new RecordingTerminal(COLUMNS, ROWS, { matchVisibleWidth: true });
		const results: (boolean | string)[] = [true, "Clipboard unavailable", false];
		const copied: string[] = [];
		const copies: Promise<boolean | string>[] = [];
		const tui = new TuiDomScreen(terminal, {
			copySelection: (text) => {
				const copy = Promise.resolve(results[copied.push(text) - 1]!);
				copies.push(copy);
				return copy;
			},
		});
		tui.setLayoutRoot(new Text("copy me", 0, 0));
		tui.start();
		try {
			tui.renderNow();
			results.forEach(() => {
				for (const data of [press(1, 1), drag(5, 1), release(5, 1)]) terminal.sendInput(data);
			});
			await Promise.all(copies);
			tui.renderNow();
			await terminal.flush();
			assert.deepStrictEqual(copied, ["copy", "copy", "copy"]);
			assert.deepStrictEqual(
				terminal
					.getViewport()
					.map((line) => line.trimEnd())
					.filter((line) => line !== ""),
				["copy me"],
			);
		} finally {
			tui.stop();
		}
	});

	it("opens links and hands mouse input to components as TuiAltScreen does", async () => {
		const pair = new Pair();
		try {
			await pair.step("first frame", () => {});
			const example = locate(pair.alt, "example");
			await pair.input("click a link", press(example.x + 1, example.y), release(example.x + 1, example.y));
			assert.deepStrictEqual(pair.alt.records.urls, ["https://example.com/7"]);

			await pair.input("click the button", press(2, 1), release(2, 1));
			await pair.input("click the button again", press(2, 1), release(2, 1));
			assert.ok(pair.alt.fixture.mouse.includes("button click 2"));

			await pair.input("press the slider", press(10, 1));
			await pair.input("drag the slider outside it", drag(20, 5));
			await pair.input("drag the slider further", drag(30, 8));
			await pair.input("release the slider", release(30, 8));
			assert.ok(pair.alt.fixture.mouse.includes("slider drag 24,7"));
			assert.strictEqual(observe(pair.alt)["focus"], "slider");

			await pair.input("right-click the transcript", press(5, 5, 2), release(5, 5, 2));
		} finally {
			pair.stop();
		}
	});

	it("searches the transcript as TuiAltScreen does", async () => {
		const pair = new Pair();
		try {
			await pair.step("first frame", () => {});
			await pair.input("open search", KEYS.search);
			await pair.input("type a query", "alpha");
			assert.ok(screenOf(pair.alt).some((line) => line.includes("/8")));
			await pair.input("next match", KEYS.down);
			await pair.input("next match again", KEYS.down);
			await pair.input("previous match", KEYS.up);
			await pair.input("next match with Enter", KEYS.enter);
			await pair.input("close search", KEYS.escape);
			await pair.step("open search with a query", (side) => side.tui.openSearch("status 3"));
			await pair.input("close search again", KEYS.escape);
		} finally {
			pair.stop();
		}
	});

	it("closes the search with the first Escape while text is selected, and only while it has the focus, as TuiAltScreen does", async () => {
		const pair = new Pair();
		const searching = () => [pair.alt, pair.dom].map((side) => screenOf(side).some((line) => line.includes("↓ Next")));
		try {
			await pair.step("first frame", () => {});
			await pair.input("open search", KEYS.search);
			await pair.input("type a query", "alpha");
			await pair.input("select transcript text", press(2, 7), drag(5, 8), release(5, 8));
			assert.strictEqual(pair.dom.tui.hasActiveSelection(), true);
			await pair.input("close search over the selection", KEYS.escape);
			assert.deepStrictEqual(searching(), [false, false]);
			assert.strictEqual(pair.dom.tui.hasActiveSelection(), true);

			await pair.input("open search again", KEYS.search);
			for (const side of [pair.alt, pair.dom]) {
				side.tui.setFocus(side.fixture.slider);
				side.terminal.sendInput(KEYS.escape);
				await side.terminal.waitForRender();
			}
			assert.deepStrictEqual(searching(), [true, true]);
		} finally {
			pair.stop();
		}
	});

	it("takes the pointer over the search box as TuiAltScreen does", async () => {
		const pair = new Pair();
		const platform = Object.getOwnPropertyDescriptor(process, "platform");
		const termProgram = process.env["TERM_PROGRAM"];
		assert.ok(platform);
		try {
			await pair.step("first frame", () => {});
			await pair.input("open search", KEYS.search);
			await pair.input("type a query", "alpha");
			const current = () => screenOf(pair.alt).join("\n").match(/ (\d+)\/8 /)?.[1];
			const first = Number(current());
			const next = locate(pair.alt, "↓ Next");
			await pair.input("hover the next button", move(next.x, next.y));
			await pair.input("press the next button", press(next.x, next.y), release(next.x, next.y));
			assert.strictEqual(current(), String((first % 8) + 1));
			const previous = locate(pair.alt, "↑ Previous");
			await pair.input("press the previous button", press(previous.x + 2, previous.y));
			await pair.input("release the previous button", release(previous.x + 2, previous.y));
			assert.strictEqual(current(), String(first));
			await pair.input("leave the buttons", move(3, 10));

			const input = locate(pair.alt, "│ alpha");
			await pair.input("click in the query", press(input.x + 4, input.y), release(input.x + 4, input.y));
			await pair.input("type at the caret", "X");
			assert.ok(screenOf(pair.alt).some((line) => line.includes("│ alXpha")));
			for (const side of [pair.alt, pair.dom]) {
				side.tui.setFocus(side.fixture.slider);
				side.tui.renderNow();
			}
			await Promise.all([pair.alt.terminal.flush(), pair.dom.terminal.flush()]);
			assert.deepStrictEqual(screenOf(pair.dom), screenOf(pair.alt));
			assert.deepStrictEqual(observe(pair.dom), observe(pair.alt));
			assert.strictEqual(observe(pair.dom).focus, "slider");
			// Unlike legacy Input, native DOM Input hides its block cursor when unfocused.
			assert.strictEqual(
				cellsOf(pair.dom, input.y - 1).some((cell) => cell.inverse),
				false,
			);
			await pair.input("click in the query again", press(input.x + 2, input.y), release(input.x + 2, input.y));
			await pair.input("type at the new caret", "Y");
			assert.ok(screenOf(pair.alt).some((line) => line.includes("│ YalXpha")));

			await pair.input("select transcript text", press(2, 6), drag(5, 7), release(5, 7));
			assert.strictEqual(pair.alt.tui.hasActiveSelection(), true);
			await pair.input("press the border of the search box", press(input.x, input.y - 1), release(input.x, input.y - 1));
			assert.strictEqual(pair.alt.tui.hasActiveSelection(), false);
			const top = pair.alt.tui.viewportTop;
			await pair.input("wheel over the search box", wheel("up", input.x + 6, input.y));
			assert.strictEqual(pair.alt.tui.viewportTop, top - 3);

			Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
			delete process.env["TERM_PROGRAM"];
			await pair.input("right-click the search box", press(input.x + 6, input.y, 2), release(input.x + 6, input.y, 2));
			assert.strictEqual(pair.alt.records.pastes, 1);
			Object.defineProperty(process, "platform", platform);
			await pair.input("close search", KEYS.escape);
		} finally {
			Object.defineProperty(process, "platform", platform);
			if (termProgram === undefined) delete process.env["TERM_PROGRAM"];
			else process.env["TERM_PROGRAM"] = termProgram;
			pair.stop();
		}
	});

	it("flashes no messages, and shows no overlays but the search box", async () => {
		const dom = createSide("dom", true);
		try {
			assert.throws(() => dom.tui.flash("Saved", 400), /TuiDomScreen flashes no messages/);
			assert.throws(
				() => dom.tui.showOverlay(new Text("panel", 0, 0), { nonCapturing: true, anchor: "top-right" }),
				/TuiDomScreen draws no overlays/,
			);
			assert.strictEqual(dom.tui.hasOverlay(), false);
			dom.tui.renderNow();
			dom.tui.openSearch();
			assert.strictEqual(dom.tui.hasOverlay(), true);
		} finally {
			dom.tui.stop();
		}
	});
});
