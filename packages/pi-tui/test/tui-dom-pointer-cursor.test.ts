import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { after, afterEach, before, beforeEach, describe, it, type TestContext } from "node:test";
import { Box as LegacyBox } from "../src/components/box.ts";
import { HStack } from "../src/components/h-stack.ts";
import { ScrollView as LegacyScrollView } from "../src/components/scroll-view.ts";
import { VStack } from "../src/components/v-stack.ts";
import { setLegacyUserSelect, type Cursor } from "../src/dom/index.ts";
import {
	AnsiComponentElement,
	Box,
	Dialog,
	type Element,
	Image,
	Input,
	Popover,
	ScrollView,
	Span,
	TextArea,
	TextBlock,
} from "../src/dom/index.ts";
import { hitTest } from "../src/dom/pointer.ts";
import { scrollbarGeometry } from "../src/dom/scrollbar.ts";
import { ElementSelectionModel } from "../src/dom/selection.ts";
import type { Component } from "../src/tui.ts";
import { TuiDomScreen, type TuiDomScreenOptions } from "../src/tui-dom-screen.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import { RecordingTerminal, TestTui } from "./test-tui.ts";

const RESET_POINTER = "\x1b]22;\x1b\\";
const EXIT_RESET_POINTER = "\x1b]22;text\x1b\\\x1b]22;\x1b\\";
const ENV_KEYS = ["TMUX", "ZELLIJ", "STY", "TERM"] as const;

function osc(shape: string): string {
	return `\x1b]22;${shape}\x1b\\`;
}

function moveSeq(x: number, y: number): string {
	return `\x1b[<35;${x + 1};${y + 1}M`;
}

function pressSeq(x: number, y: number): string {
	return `\x1b[<0;${x + 1};${y + 1}M`;
}

function dragSeq(x: number, y: number): string {
	return `\x1b[<32;${x + 1};${y + 1}M`;
}

function releaseSeq(x: number, y: number): string {
	return `\x1b[<0;${x + 1};${y + 1}m`;
}

function rightPressSeq(x: number, y: number): string {
	return `\x1b[<2;${x + 1};${y + 1}M`;
}

function rightReleaseSeq(x: number, y: number): string {
	return `\x1b[<2;${x + 1};${y + 1}m`;
}

function wheelDownSeq(x: number, y: number): string {
	return `\x1b[<65;${x + 1};${y + 1}M`;
}

function isOscWrite(write: string): boolean {
	return write.startsWith("\x1b]22;");
}

class StaticLines implements Component {
	private readonly lines: readonly string[];
	constructor(lines: readonly string[]) {
		this.lines = lines;
	}
	render(): readonly string[] {
		return this.lines;
	}
	invalidate(): void {}
}

class Harness {
	readonly tui: TestTui;
	private stopped = false;

	constructor(columns = 60, rows = 20, options: TuiDomScreenOptions = {}) {
		this.tui = new TestTui(columns, rows, { copyOnSelect: false, ...options });
	}

	async start(...elements: Element[]): Promise<void> {
		if (elements.length > 0) this.tui.document.root.append(...elements);
		await this.tui.start();
		await this.tui.draw();
	}

	mark(): number {
		return this.tui.terminal.writes.length;
	}

	oscSince(mark: number): string[] {
		return this.tui.terminal.writes.slice(mark).filter(isOscWrite);
	}

	send(...sequences: string[]): void {
		for (const data of sequences) this.tui.terminal.sendInput(data);
	}

	async move(x: number, y: number): Promise<void> {
		this.send(moveSeq(x, y));
		await this.tui.draw();
	}

	async draw(): Promise<void> {
		await this.tui.draw();
	}

	stop(): void {
		if (this.stopped) return;
		this.stopped = true;
		this.tui.stop();
	}
}

function setup(t: TestContext, columns = 60, rows = 20, options: TuiDomScreenOptions = {}): Harness {
	const harness = new Harness(columns, rows, options);
	t.after(() => harness.stop());
	return harness;
}

function boxAt(width: number, height: number, cursor?: Cursor): Box {
	const box = new Box();
	box.style.width = width;
	box.style.height = height;
	if (cursor !== undefined) box.style.cursor = cursor;
	return box;
}

function barCells(view: ScrollView | TextArea): { thumb: [number, number]; track?: [number, number] } {
	const geometry = scrollbarGeometry(view, view.getBoundingClientRect(), "y");
	assert.ok(geometry, "vertical scrollbar present");
	let track: [number, number] | undefined;
	if (geometry.thumbStart > geometry.trackStart) track = [geometry.line, geometry.trackStart];
	else if (geometry.thumbStart + geometry.thumbLength < geometry.trackStart + geometry.trackLength) {
		track = [geometry.line, geometry.thumbStart + geometry.thumbLength];
	}
	return { thumb: [geometry.line, geometry.thumbStart], track };
}

describe("TuiDomScreen OSC 22 pointer cursor", () => {
	let savedEnv: Record<string, string | undefined>;

	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	beforeEach(() => {
		savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
		for (const key of ENV_KEYS) delete process.env[key];
		process.env["TERM"] = "xterm-256color";
	});

	afterEach(() => {
		for (const key of ENV_KEYS) {
			const value = savedEnv[key];
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});

	it("emits no OSC 22 at startup or on keyboard input without mouse input", async (t) => {
		const harness = setup(t);
		const box = boxAt(20, 4, "pointer");
		box.append(new TextBlock("hello"));
		await harness.start(box);
		harness.send("a");
		harness.send("\r");
		await harness.draw();
		assert.deepStrictEqual(harness.tui.terminal.writes.filter(isOscWrite), []);
		harness.stop();
		assert.deepStrictEqual(harness.tui.terminal.writes.filter(isOscWrite), []);
	});

	it("shows default over a blank Box and deduplicates moves with the same shape", async (t) => {
		const harness = setup(t);
		await harness.start(boxAt(30, 8));
		assert.deepStrictEqual(harness.oscSince(0), []);

		const m1 = harness.mark();
		await harness.move(3, 2);
		assert.deepStrictEqual(harness.oscSince(m1), [osc("default")]);

		const m2 = harness.mark();
		await harness.move(6, 4);
		harness.send(`\x1b[<64;7;5M`);
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(m2), []);
	});

	it("resolves explicit cursor keywords, inheritance and auto truncation", async (t) => {
		const harness = setup(t, 60, 30);
		const single = boxAt(40, 4);
		const parent = boxAt(40, 5, "grab");
		const plainChild = boxAt(10, 1);
		const autoChild = boxAt(10, 2, "auto");
		autoChild.append(new TextBlock("hi"));
		parent.append(plainChild, autoChild);
		const root = new Box();
		root.style.flexDirection = "column";
		root.append(single, parent);
		await harness.start(root);

		const keywords: readonly Cursor[] = [
			"pointer",
			"ew-resize",
			"grab",
			"not-allowed",
			"none",
			"crosshair",
			"context-menu",
			"vertical-text",
			"col-resize",
			"nesw-resize",
			"nwse-resize",
			"all-scroll",
			"zoom-in",
			"zoom-out",
			"progress",
			"wait",
			"cell",
			"copy",
			"alias",
			"no-drop",
			"grabbing",
		];
		await harness.move(1, 1);
		for (const cursor of keywords) {
			const mark = harness.mark();
			single.style.cursor = cursor;
			await harness.draw();
			assert.deepStrictEqual(harness.oscSince(mark), [osc(cursor)], cursor);
		}

		const parentTop = 4;
		const grabPlainM = harness.mark();
		await harness.move(1, parentTop);
		assert.deepStrictEqual(harness.oscSince(grabPlainM), [osc("grab")]);

		const autoBlankM = harness.mark();
		await harness.move(8, parentTop + 1);
		assert.deepStrictEqual(harness.oscSince(autoBlankM), [osc("default")]);

		const autoTextM = harness.mark();
		await harness.move(1, parentTop + 1);
		assert.deepStrictEqual(harness.oscSince(autoTextM), [osc("text")]);
	});

	it("resolves TextBlock auto cursor for selectable text, line-end blanks, userSelect none and CJK cells", async (t) => {
		const harness = setup(t);
		const normal = new TextBlock("abc");
		const unselectable = new TextBlock("noread");
		unselectable.style.userSelect = "none";
		const cjk = new TextBlock();
		const wide = new Span("中");
		wide.style.cursor = "grab";
		cjk.append(wide, "ab");

		const root = new Box();
		root.style.flexDirection = "column";
		root.append(normal, unselectable, new TextBlock("pad"), cjk);
		await harness.start(root);

		const textMark = harness.mark();
		await harness.move(1, 0);
		assert.deepStrictEqual(harness.oscSince(textMark), [osc("text")]);

		const lineEndMark = harness.mark();
		await harness.move(6, 0);
		assert.deepStrictEqual(harness.oscSince(lineEndMark), [osc("default")]);

		await harness.move(0, 0);
		const unselectableMark = harness.mark();
		await harness.move(1, 1);
		assert.deepStrictEqual(harness.oscSince(unselectableMark), [osc("default")]);

		const wideMark = harness.mark();
		await harness.move(1, 3);
		assert.deepStrictEqual(harness.oscSince(wideMark), [osc("grab")]);
		await harness.move(6, 0);
		const wideLeftMark = harness.mark();
		await harness.move(0, 3);
		assert.deepStrictEqual(harness.oscSince(wideLeftMark), [osc("grab")]);
	});

	it("resolves mixed Span.href and explicit Span cursors inside a TextBlock", async (t) => {
		const harness = setup(t);
		const block = new TextBlock();
		const plain = new Span("plain ");
		const link = new Span("link");
		link.href = "https://example.com";
		const helpLink = new Span("help");
		helpLink.href = "https://example.com/help";
		helpLink.style.cursor = "help";
		const grabSpan = new Span("grab");
		grabSpan.style.cursor = "grab";
		block.append(plain, link, " ", helpLink, " ", grabSpan);
		await harness.start(block);

		const row = harness.tui.screen()[0]!;
		const plainX = row.indexOf("plain");
		const linkX = row.indexOf("link");
		const helpX = row.indexOf("help");
		const grabX = row.indexOf("grab");
		assert.ok(plainX >= 0 && linkX > plainX && helpX > linkX && grabX > helpX, `spans painted on ${row}`);

		let mark = harness.mark();
		await harness.move(plainX + 2, 0);
		await harness.move(linkX + 1, 0);
		await harness.move(helpX + 1, 0);
		await harness.move(grabX + 1, 0);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("text"), osc("pointer"), osc("help"), osc("grab")]);

		mark = harness.mark();
		block.style.cursor = "default";
		await harness.draw();
		await harness.move(plainX + 2, 0);
		await harness.move(linkX + 1, 0);
		await harness.move(helpX + 1, 0);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("default"), osc("pointer"), osc("help")]);

		await harness.move(2, 5);
		const inner = new Span("inner");
		inner.style.cursor = "copy";
		link.append(inner);
		await harness.draw();
		const innerX = harness.tui.screen()[0]!.indexOf("inner");
		assert.ok(innerX >= 0, "inner span painted");
		mark = harness.mark();
		await harness.move(innerX + 1, 0);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("copy")]);
	});

	it("takes the pointer shape over an element set to pointerEvents none from what is under it", async (t) => {
		const harness = setup(t, 40, 8);
		const marker = new TextBlock("● ");
		Object.assign(marker.style, { width: 2, flexShrink: 0, pointerEvents: "none", cursor: "pointer" });
		const help = boxAt(30, 1, "help");
		help.style.flexDirection = "row";
		help.append(marker, new TextBlock("reply"));
		const margin = new Span("  ");
		Object.assign(margin.style, { userSelect: "none", pointerEvents: "none", cursor: "grab" });
		const code = new TextBlock();
		code.append(margin, "code");
		const icon = new Span("+");
		icon.style.pointerEvents = "none";
		const copy = new Span("path ");
		copy.style.cursor = "pointer";
		copy.append(icon);
		const footer = new TextBlock();
		footer.append(copy);
		const faded = boxAt(30, 1, "wait");
		faded.style.pointerEvents = "none";
		faded.append(new TextBlock("faded"));
		const cell = boxAt(30, 1, "cell");
		cell.append(faded);
		const root = new Box();
		root.append(help, code, footer, cell, boxAt(30, 1, "crosshair"));
		await harness.start(root);

		const shapes: [string, number, number, string][] = [
			["a block under its own cursor", 0, 0, "help"],
			["selectable text beside it", 3, 0, "help"],
			["a span in selectable text", 0, 1, "default"],
			["the text beside that span", 3, 1, "text"],
			["a span in a span that sets the cursor", 5, 2, "pointer"],
			["a box and the text in it", 1, 3, "cell"],
		];
		for (const [name, x, y, shape] of shapes) {
			await harness.move(1, 4);
			const mark = harness.mark();
			await harness.move(x, y);
			assert.deepStrictEqual(harness.oscSince(mark), [osc(shape)], name);
		}
	});

	it("shows the I-beam over a span set back to auto in a text block set to pointerEvents none, and the shape of what is under the rest of the block, as Chrome does", async (t) => {
		const harness = setup(t, 40, 4);
		const span = new Span("auto span");
		span.style.pointerEvents = "auto";
		const text = new TextBlock("before ");
		text.append(span, " after");
		text.style.pointerEvents = "none";
		const host = boxAt(30, 1);
		host.append(text);
		await harness.start(host, boxAt(30, 1, "crosshair"));

		for (const [name, x, shape] of [
			["the span", 9, "text"],
			["the text before it", 2, "default"],
		] as const) {
			await harness.move(1, 1);
			const mark = harness.mark();
			await harness.move(x, 0);
			assert.deepStrictEqual(harness.oscSince(mark), [osc(shape)], name);
		}
	});

	it("takes the pointer shape over a popover set to pointerEvents none from the page under it, and the arrow over a modal dialog set to none and its backdrop, as Chrome does over the root", async (t) => {
		const harness = setup(t, 40, 10);
		const page = boxAt(40, 1, "help");
		page.append(new TextBlock("page text under the popover"));
		const popover = new Popover();
		Object.assign(popover.style, { top: 0, left: 5, cursor: "wait", pointerEvents: "none" });
		popover.append(new TextBlock("popover"));
		const text = new TextBlock("dialog text");
		const handle = new TextBlock("handle");
		Object.assign(handle.style, { cursor: "crosshair", pointerEvents: "auto" });
		const dialog = new Dialog();
		Object.assign(dialog.style, { cursor: "wait", pointerEvents: "none" });
		dialog.append(text, handle);
		await harness.start(page, boxAt(40, 1, "crosshair"), popover, dialog);
		popover.show();
		await harness.draw();

		await harness.move(1, 1);
		const mark = harness.mark();
		await harness.move(7, 0);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("help")], "the popover");
		popover.close();
		dialog.showModal();
		await harness.draw();
		const over = (element: Element): [number, number] => {
			const { x, y } = element.getBoundingClientRect();
			return [x + 1, y];
		};
		for (const [name, [x, y]] of [
			["the dialog's text", over(text)],
			["its backdrop", [0, 9]],
		] as const) {
			await harness.move(...over(handle));
			const before = harness.mark();
			await harness.move(x, y);
			assert.deepStrictEqual(harness.oscSince(before), [osc("default")], name);
		}
	});

	it("shows the hand over a span set to pointerEvents none in a link, as Chrome shows that of the link, or the shape the link sets", async (t) => {
		const harness = setup(t, 40, 8);
		const icon = (): Span => {
			const span = new Span("+");
			span.style.pointerEvents = "none";
			return span;
		};
		const link = (...content: (string | Span)[]): Span => {
			const span = new Span();
			span.href = "https://example.com/path";
			span.append(...content);
			return span;
		};
		const line = (...content: (string | Span)[]): TextBlock => {
			const text = new TextBlock();
			text.append(...content);
			return text;
		};
		const grab = boxAt(30, 1, "grab");
		grab.append(line(link("path ", icon())));
		const help = link("path ", icon());
		help.style.cursor = "help";
		const inner = new Span("path ");
		inner.append(icon());
		const plain = new Span("path ");
		plain.append(icon());
		const root = new Box();
		root.append(line(link("path ", icon())), grab, line(help), line(link(inner)), line(plain), boxAt(30, 1, "crosshair"));
		await harness.start(root);

		for (const [name, y, shape] of [
			["a link", 0, "pointer"],
			["a link in a box that sets the shape", 1, "pointer"],
			["a link that sets the shape", 2, "help"],
			["a span in a link", 3, "pointer"],
			["a span outside a link", 4, "default"],
		] as const) {
			await harness.move(1, 5);
			const mark = harness.mark();
			await harness.move(5, y);
			assert.deepStrictEqual(harness.oscSince(mark), [osc(shape)], name);
		}
	});

	it("resolves Input and TextArea content vs scrollbar cursors and auto/thin bars", async (t) => {
		const harness = setup(t, 50, 24);
		const outer = boxAt(40, 6, "default");
		const input = new Input();
		input.style.width = 14;
		input.style.height = 1;
		input.style.flexShrink = 0;
		const textArea = new TextArea();
		textArea.style.width = 14;
		textArea.style.height = 4;
		textArea.style.flexShrink = 0;
		textArea.value = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
		outer.append(input, textArea);

		const bars = boxAt(30, 6, "pointer");
		bars.style.flexDirection = "row";
		bars.style.flexShrink = 0;
		const view = new ScrollView();
		Object.assign(view.style, { width: 12, height: 6, cursor: "pointer", scrollbarWidth: "auto", flexShrink: 0 });
		view.append(new TextBlock(Array.from({ length: 40 }, (_, i) => `row ${i}`).join("\n")));
		const viewArea = new TextArea();
		Object.assign(viewArea.style, { width: 12, height: 6, scrollbarWidth: "auto", flexShrink: 0 });
		viewArea.value = Array.from({ length: 40 }, (_, i) => `area ${i}`).join("\n");
		bars.append(view, viewArea);

		await harness.start(outer, bars);

		const inputRect = input.getBoundingClientRect();
		let mark = harness.mark();
		await harness.move(inputRect.x + 2, inputRect.y);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("text")]);

		mark = harness.mark();
		input.style.cursor = "not-allowed";
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), [osc("not-allowed")]);

		mark = harness.mark();
		input.style.cursor = "auto";
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), [osc("text")]);

		await harness.move(25, 0);
		const taRect = textArea.getBoundingClientRect();
		mark = harness.mark();
		await harness.move(taRect.x + 2, taRect.y + 1);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("text")]);

		const viewRect = view.getBoundingClientRect();
		mark = harness.mark();
		await harness.move(viewRect.x + 1, viewRect.y + 1);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("pointer")]);
		const autoViewBar = barCells(view);
		mark = harness.mark();
		await harness.move(...autoViewBar.thumb);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("default")]);
		assert.ok(autoViewBar.track);
		await harness.move(viewRect.x + 1, viewRect.y + 1);
		mark = harness.mark();
		await harness.move(...autoViewBar.track);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("default")]);

		view.style.scrollbarWidth = "thin";
		await harness.draw();
		mark = harness.mark();
		await harness.move(...barCells(view).thumb);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("default")]);

		for (const width of ["auto", "thin"] as const) {
			viewArea.style.scrollbarWidth = width;
			await harness.draw();
			const areaRect = viewArea.getBoundingClientRect();
			const bar = barCells(viewArea);
			await harness.move(areaRect.x + 2, areaRect.y + 1);
			mark = harness.mark();
			await harness.move(...bar.thumb);
			assert.deepStrictEqual(harness.oscSince(mark), [osc("default")], `TextArea ${width} thumb`);
			if (width === "auto") {
				assert.ok(bar.track);
				await harness.move(areaRect.x + 2, areaRect.y + 1);
				mark = harness.mark();
				await harness.move(...bar.track);
				assert.deepStrictEqual(harness.oscSince(mark), [osc("default")], "TextArea auto track");
			}
		}
	});

	it("keeps text cursor while dragging a text selection over pointer elements and switches on release", async (t) => {
		const harness = setup(t, 40, 12);
		const root = new Box();
		root.style.flexDirection = "column";
		const text = new TextBlock("hello world");
		const pointerBox = boxAt(12, 3, "pointer");
		root.append(text, new TextBlock("spacer"), pointerBox);
		await harness.start(root);

		await harness.move(1, 0);
		let mark = harness.mark();
		harness.send(pressSeq(1, 0));
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), []);

		mark = harness.mark();
		harness.send(dragSeq(3, 2), dragSeq(4, 2));
		assert.deepStrictEqual(harness.oscSince(mark), []);
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), []);

		mark = harness.mark();
		harness.send(releaseSeq(4, 2));
		assert.deepStrictEqual(harness.oscSince(mark), [osc("pointer")]);
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), [osc("pointer")]);
	});

	it("hit-tests a press on the page once to start a selection", async (t) => {
		const harness = setup(t, 40, 10);
		await harness.start(new TextBlock("hello world"));
		const pressAt = t.mock.method(ElementSelectionModel.prototype, "pressAt");
		harness.send(pressSeq(1, 0), dragSeq(4, 0));
		assert.strictEqual(pressAt.mock.callCount(), 1);
		assert.ok(harness.tui.host.hasActiveSelection());
	});

	it("keeps default cursor while dragging a DOM scrollbar over pointer elements and switches on release", async (t) => {
		const harness = setup(t, 40, 12);
		const root = new Box();
		root.style.flexDirection = "row";
		const view = new ScrollView();
		Object.assign(view.style, { width: 12, height: 6, cursor: "pointer", scrollbarWidth: "auto", flexShrink: 0 });
		view.append(new TextBlock(Array.from({ length: 40 }, (_, i) => `item ${i}`).join("\n")));
		const button = boxAt(12, 6, "pointer");
		button.style.flexShrink = 0;
		root.append(view, button);
		await harness.start(root);

		const viewRect = view.getBoundingClientRect();
		const barX = viewRect.x + viewRect.width - 1;
		await harness.move(barX, 0);
		assert.deepStrictEqual(harness.oscSince(0).at(-1), osc("default"));

		const mark = harness.mark();
		harness.send(pressSeq(barX, 0));
		harness.send(dragSeq(14, 2), dragSeq(15, 3));
		assert.deepStrictEqual(harness.oscSince(mark), []);
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), []);

		const releaseMark = harness.mark();
		harness.send(releaseSeq(15, 3));
		assert.deepStrictEqual(harness.oscSince(releaseMark), [osc("pointer")]);
	});

	it("keeps default cursor while dragging a legacy scrollbar and switches on release", async (t) => {
		const lines = Array.from({ length: 40 }, (_, i) => `legacy row ${i}`);
		const legacy = new LegacyScrollView(new StaticLines(lines), { primary: true, scrollbar: "always" });
		const harness = setup(t, 40, 12);
		harness.tui.host.setLayoutRoot(legacy);
		await harness.start();

		let barColumn = -1;
		for (let x = 0; x < 40; x++) {
			const ch = harness.tui.cell(x, 1).chars;
			if (ch === "│" || ch === "┃" || ch === "█") {
				barColumn = x;
				break;
			}
		}
		assert.ok(barColumn >= 0, "legacy scrollbar drawn");

		await harness.move(barColumn, 1);
		assert.deepStrictEqual(harness.oscSince(0).at(-1), osc("default"));
		let mark = harness.mark();
		harness.send(pressSeq(barColumn, 1));
		harness.send(dragSeq(3, 2));
		assert.deepStrictEqual(harness.oscSince(mark), []);
		mark = harness.mark();
		harness.send(releaseSeq(3, 2));
		assert.deepStrictEqual(harness.oscSince(mark), [osc("text")]);
	});

	it("shows text while a drag from a legacy scrollbar that search keeps from dragging selects text", async (t) => {
		const lines = Array.from({ length: 40 }, (_, index) => `alpha row ${index}`);
		const legacy = new LegacyScrollView(new StaticLines(lines), { primary: true, scrollbar: "always" });
		const harness = setup(t, 40, 12);
		harness.tui.host.setLayoutRoot(legacy);
		await harness.start();
		harness.send("\x06");
		await harness.tui.flush();
		await harness.draw();

		const barX = harness.tui.terminal.columns - 1;
		const barY = harness.tui
			.screen()
			.findIndex(
				(_, row) => harness.tui.cell(barX, row).chars === "│" && hitTest(harness.tui.document, barX, row)?.layer === undefined,
			);
		assert.ok(barY >= 0, `scrollbar track outside the search box:\n${harness.tui.screen().join("\n")}`);
		const scrollTop = legacy.scrollTop;

		await harness.move(barX, barY);
		const mark = harness.mark();
		harness.send(pressSeq(barX, barY), dragSeq(2, barY + 1));
		await harness.draw();
		assert.strictEqual(legacy.scrollTop, scrollTop);
		assert.ok(harness.tui.host.hasActiveSelection());
		assert.deepStrictEqual(harness.oscSince(mark), [osc("text")]);
	});

	it("keeps text for a drag from the column of a hidden auto legacy scrollbar, and the arrow once the bar shows", async (t) => {
		const lines = Array.from({ length: 40 }, (_, index) => `row ${index} `.padEnd(40, "x"));
		const legacy = new LegacyScrollView(new StaticLines(lines), { primary: true, scrollbar: "hidden" });
		const harness = setup(t, 40, 12);
		harness.tui.host.setLayoutRoot(legacy);
		await harness.start();
		const barX = harness.tui.terminal.columns - 1;
		await harness.move(barX, 1);
		legacy.setScrollbar("auto");
		await harness.draw();
		assert.strictEqual(legacy.isScrollbarVisible, false);
		assert.deepStrictEqual(harness.oscSince(0), [osc("text")]);

		let mark = harness.mark();
		harness.send(pressSeq(barX, 1), dragSeq(4, 3));
		await harness.draw();
		assert.ok(harness.tui.host.hasActiveSelection());
		assert.deepStrictEqual(harness.oscSince(mark), []);
		harness.send(releaseSeq(4, 3));

		await harness.move(barX, 1);
		assert.strictEqual(legacy.isScrollbarVisible, true);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("default")]);
		const scrollTop = legacy.scrollTop;
		mark = harness.mark();
		harness.send(pressSeq(barX, 1), dragSeq(4, 3));
		await harness.draw();
		assert.notStrictEqual(legacy.scrollTop, scrollTop);
		assert.deepStrictEqual(harness.oscSince(mark), []);
	});

	it("resolves legacy links and text through AnsiComponentElement", async (t) => {
		const harness = setup(t, 40, 10);
		const linkLine = `\x1b]8;;https://example.com\x1b\\visit\x1b]8;;\x1b\\ plain`;
		const lines = [linkLine, "hi", "", "more text"];
		const legacy = new LegacyScrollView(new StaticLines(lines), { primary: true, scrollbar: "hidden" });
		harness.tui.host.setLayoutRoot(legacy);
		await harness.start();

		let mark = harness.mark();
		await harness.move(1, 0);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("pointer")]);

		mark = harness.mark();
		await harness.move(9, 0);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("text")]);

		mark = harness.mark();
		await harness.move(2, 2);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("default")]);

		await harness.move(1, 0);
		mark = harness.mark();
		await harness.move(5, 1);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("default")]);

		setLegacyUserSelect(legacy, "none");
		await harness.draw();
		await harness.move(1, 0);
		mark = harness.mark();
		await harness.move(1, 3);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("default")]);
	});

	it("resolves links, then its own or the inherited cursor, over an AnsiComponentElement", async (t) => {
		const harness = setup(t, 40, 10);
		const container = boxAt(30, 3, "grab");
		const line = "\x1b]8;;https://example.com\x1b\\visit\x1b]8;;\x1b\\ plain text";
		const legacy = new AnsiComponentElement(new StaticLines([line]));
		legacy.style.cursor = "auto";
		container.append(legacy);
		await harness.start(container);

		await harness.move(8, 0);
		assert.deepStrictEqual(harness.oscSince(0), [osc("text")]);
		let mark = harness.mark();
		await harness.move(25, 0);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("default")]);

		mark = harness.mark();
		legacy.style.cursor = "crosshair";
		await harness.draw();
		await harness.move(8, 0);
		await harness.move(1, 0);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("crosshair"), osc("pointer")]);
	});

	it("shows the cursor set directly on an Image style", async (t) => {
		const harness = setup(t);
		const image = new Image();
		image.alt = "picture";
		image.style.cursor = "zoom-in";
		await harness.start(image);

		const mark = harness.mark();
		await harness.move(1, 0);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("zoom-in")]);
	});

	it("emits no OSC 22 after stop() and start() until the mouse moves again", async (t) => {
		const harness = setup(t);
		await harness.start(boxAt(30, 5, "pointer"));
		await harness.move(2, 1);
		assert.deepStrictEqual(harness.oscSince(0), [osc("pointer")]);

		harness.tui.stop();
		const mark = harness.mark();
		await harness.tui.start();
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), []);

		await harness.move(3, 1);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("pointer")]);
	});

	it("lets an inner legacy userSelect text override an outer userSelect none for the cursor", async (t) => {
		const inner = new VStack([new StaticLines(["inner text"])]);
		const outer = new VStack([new StaticLines(["outer text"]), inner]);
		setLegacyUserSelect(outer, "none");
		setLegacyUserSelect(inner, "text");
		const harness = setup(t, 40, 10);
		harness.tui.host.setLayoutRoot(outer);
		await harness.start();

		const screen = harness.tui.screen();
		const outerRow = screen.findIndex((line) => line.includes("outer text"));
		const innerRow = screen.findIndex((line) => line.includes("inner text"));
		assert.ok(outerRow >= 0 && innerRow >= 0, `legacy rows painted:\n${screen.join("\n")}`);

		const mark = harness.mark();
		await harness.move(1, outerRow);
		await harness.move(1, innerRow);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("default"), osc("text")]);
	});

	it("syncs cursor on the next frame after style, visibility, scroll, Dialog and Popover changes without moving", async (t) => {
		const harness = setup(t, 60, 20);

		const under = boxAt(30, 4, "grab");
		const over = boxAt(30, 4, "help");
		Object.assign(under.style, { position: "absolute", top: 0, left: 0 });
		Object.assign(over.style, { position: "absolute", top: 0, left: 0 });
		const stackBox = boxAt(30, 4);
		stackBox.append(under, over);

		const scroller = new ScrollView();
		Object.assign(scroller.style, { width: 20, height: 3, scrollbarWidth: "none" });
		const first = boxAt(20, 3, "cell");
		const second = boxAt(20, 3, "crosshair");
		scroller.append(first, second);

		const pointerStrip = boxAt(60, 3, "pointer");
		const root = new Box();
		root.style.flexDirection = "column";
		root.append(stackBox, scroller, pointerStrip);
		await harness.start(root);

		await harness.move(2, 1);
		let mark = harness.mark();
		over.style.cursor = "zoom-in";
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), [osc("zoom-in")]);

		mark = harness.mark();
		over.hidden = true;
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), [osc("grab")]);

		await harness.move(2, 5);
		mark = harness.mark();
		scroller.scrollTop = 3;
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), [osc("crosshair")]);

		await harness.move(2, 8);
		const dialog = new Dialog();
		const dialogContent = boxAt(12, 3, "ew-resize");
		dialog.append(dialogContent);
		harness.tui.document.root.append(dialog);

		mark = harness.mark();
		dialog.showModal();
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), [osc("default")]);

		const dialogRect = dialog.getBoundingClientRect();
		const innerX = dialogRect.x + 2;
		const innerY = dialogRect.y + 1;
		mark = harness.mark();
		await harness.move(innerX, innerY);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("ew-resize")]);

		await harness.move(2, 8);
		mark = harness.mark();
		dialog.style.cursor = "help";
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), [osc("help")]);

		mark = harness.mark();
		dialog.close();
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), [osc("pointer")]);

		const popover = new Popover();
		Object.assign(popover.style, { top: 0, left: 0, width: 10, height: 4 });
		const popContent = boxAt(10, 4, "context-menu");
		popover.append(popContent);
		harness.tui.document.root.append(popover);
		await harness.move(2, 1);
		mark = harness.mark();
		popover.show();
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), [osc("context-menu")]);

		mark = harness.mark();
		popover.close();
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), [osc("grab")]);
	});

	it("shows pointer over search previous/next buttons and text over its input", async (t) => {
		const harness = setup(t, 60, 16);
		const legacy = new LegacyScrollView(new StaticLines(["alpha beta gamma", "alpha again"]), {
			primary: true,
		});
		harness.tui.host.setLayoutRoot(legacy);
		await harness.start();

		harness.send("\x06");
		await harness.tui.flush();
		await harness.draw();

		const screen = harness.tui.screen();
		const navRow = screen.findIndex((line) => line.includes("↑ Previous") && line.includes("↓ Next"));
		const inputRow = screen.findIndex((line) => line.includes("Find in transcript"));
		assert.ok(navRow >= 0 && inputRow >= 0, `search box visible:\n${screen.join("\n")}`);
		const prevX = screen[navRow]!.indexOf("↑ Previous");
		const nextX = screen[navRow]!.indexOf("↓ Next");
		const inputX = screen[inputRow]!.indexOf("Find in transcript");

		const mark = harness.mark();
		await harness.move(prevX + 2, navRow);
		await harness.move(inputX + 1, inputRow);
		await harness.move(nextX + 2, navRow);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("pointer"), osc("text"), osc("pointer")]);
	});

	it("resets the pointer shape on FOCUS_OUT and re-emits on later movement", async (t) => {
		const harness = setup(t, 40, 10);
		const box = boxAt(30, 5, "pointer");
		await harness.start(box);

		await harness.move(2, 1);
		let mark = harness.mark();
		harness.send("\x1b[O");
		assert.deepStrictEqual(harness.oscSince(mark), [RESET_POINTER]);
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), [RESET_POINTER]);

		mark = harness.mark();
		harness.send("\x1b[O");
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(mark), []);

		mark = harness.mark();
		await harness.move(3, 2);
		assert.deepStrictEqual(harness.oscSince(mark), [osc("pointer")]);
	});

	it("writes exit cursor reset on stop whenever a cursor shape was emitted, including after FOCUS_OUT", async (t) => {
		const movedHarness = setup(t, 40, 10);
		await movedHarness.start(boxAt(30, 5, "pointer"));
		await movedHarness.move(2, 1);
		let mark = movedHarness.mark();
		movedHarness.stop();
		assert.deepStrictEqual(movedHarness.oscSince(mark), [EXIT_RESET_POINTER]);

		const idleHarness = setup(t, 40, 10);
		await idleHarness.start(boxAt(30, 5, "pointer"));
		mark = idleHarness.mark();
		idleHarness.stop();
		assert.deepStrictEqual(idleHarness.oscSince(mark), []);

		const focusOutHarness = setup(t, 40, 10);
		await focusOutHarness.start(boxAt(30, 5, "pointer"));
		await focusOutHarness.move(2, 1);
		focusOutHarness.send("\x1b[O");
		mark = focusOutHarness.mark();
		focusOutHarness.stop();
		assert.deepStrictEqual(focusOutHarness.oscSince(mark), [EXIT_RESET_POINTER]);
	});

	it("prefixes exit restore sequences with the pointer reset whenever a cursor was emitted, including after FOCUS_OUT", () => {
		class InspectableScreen extends TuiDomScreen {
			exitPrefix(): string {
				return this.getExitRestorePrefix();
			}
		}
		const make = () => {
			const terminal = new RecordingTerminal(40, 10, { matchVisibleWidth: true });
			const host = new InspectableScreen(terminal);
			const box = boxAt(30, 5, "pointer");
			host.document.root.append(box);
			return { terminal, host };
		};

		const idle = make();
		idle.host.start();
		idle.host.renderNow();
		assert.ok(!idle.host.exitPrefix().includes("\x1b]22;"));
		idle.terminal.writes.length = 0;
		idle.host.stop();
		assert.deepStrictEqual(idle.terminal.writes.filter(isOscWrite), []);

		const active = make();
		active.host.start();
		active.host.renderNow();
		active.terminal.sendInput(moveSeq(2, 1));
		assert.deepStrictEqual(active.terminal.writes.filter(isOscWrite), [osc("pointer")]);
		assert.ok(active.host.exitPrefix().startsWith(EXIT_RESET_POINTER));
		assert.ok(!active.host.exitPrefix().includes("\x1b]22;"));
		active.terminal.writes.length = 0;
		active.host.stop();
		assert.deepStrictEqual(active.terminal.writes.filter(isOscWrite), []);

		const focusOut = make();
		focusOut.host.start();
		focusOut.host.renderNow();
		focusOut.terminal.sendInput(moveSeq(2, 1));
		focusOut.terminal.sendInput("\x1b[O");
		assert.deepStrictEqual(focusOut.terminal.writes.filter(isOscWrite), [osc("pointer"), RESET_POINTER]);
		assert.ok(focusOut.host.exitPrefix().startsWith(EXIT_RESET_POINTER));
		assert.ok(!focusOut.host.exitPrefix().includes("\x1b]22;"));
	});

	it("resets the pointer shape through the real process exit handler without stop(), including after FOCUS_OUT", () => {
		const script = `
			import { writeSync } from "node:fs";
			import { TuiDomScreen } from ${JSON.stringify(new URL("../src/tui-dom-screen.ts", import.meta.url).href)};
			import { VirtualTerminal } from ${JSON.stringify(new URL("./virtual-terminal.ts", import.meta.url).href)};
			import { Box } from ${JSON.stringify(new URL("../src/dom/element.ts", import.meta.url).href)};

			const osc = [];
			class ExitTerminal extends VirtualTerminal {
				write(data) {
					if (data.startsWith("\\x1b]22;")) osc.push(data);
					super.write(data);
				}
				restoreOnExit(before) {
					writeSync(1, JSON.stringify({ before, osc }));
				}
			}
			const terminal = new ExitTerminal(40, 10, { matchVisibleWidth: true });
			const host = new TuiDomScreen(terminal);
			const box = new Box();
			box.style.width = 30;
			box.style.height = 5;
			box.style.cursor = "pointer";
			host.document.root.append(box);
			host.start();
			host.renderNow();
			if (process.env.MODE === "move" || process.env.MODE === "focus-out") terminal.sendInput(${JSON.stringify(moveSeq(2, 1))});
			if (process.env.MODE === "focus-out") terminal.sendInput("\\x1b[O");
			process.exit(0);
		`;
		const run = (mode: "move" | "none" | "focus-out") => {
			const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
				encoding: "utf8",
				env: {
					PATH: process.env["PATH"] ?? "",
					HOME: process.env["HOME"] ?? "",
					TERM: "xterm-256color",
					PI_IMAGE_PROTOCOL: "none",
					MODE: mode,
				},
				timeout: 15_000,
			});
			assert.strictEqual(result.status, 0, result.stderr);
			return JSON.parse(result.stdout.trim()) as { before: string; osc: string[] };
		};

		const moved = run("move");
		assert.deepStrictEqual(moved.osc, [osc("pointer")]);
		assert.ok(moved.before.startsWith(EXIT_RESET_POINTER), JSON.stringify(moved.before));

		const focusOut = run("focus-out");
		assert.deepStrictEqual(focusOut.osc, [osc("pointer"), RESET_POINTER]);
		assert.ok(focusOut.before.startsWith(EXIT_RESET_POINTER), JSON.stringify(focusOut.before));

		const still = run("none");
		assert.deepStrictEqual(still.osc, []);
		assert.ok(!still.before.includes("\x1b]22;"));
	});

	it("emits no OSC 22 inside tmux, zellij, screen or TERM prefixes of them", async (t) => {
		const environments: Array<Record<string, string>> = [
			{ TMUX: "1", TERM: "xterm-256color" },
			{ ZELLIJ: "1", TERM: "xterm-256color" },
			{ STY: "1", TERM: "xterm-256color" },
			{ TERM: "tmux-256color" },
			{ TERM: "screen-256color" },
			{ TERM: "TMUX" },
		];
		for (const environment of environments) {
			await t.test(JSON.stringify(environment), async (sub) => {
				for (const key of ["TMUX", "ZELLIJ", "STY"] as const) {
					if (environment[key] === undefined) delete process.env[key];
					else process.env[key] = environment[key];
				}
				process.env["TERM"] = environment["TERM"]!;

				const harness = setup(sub, 40, 10);
				await harness.start(boxAt(30, 5, "pointer"));
				await harness.move(2, 1);
				harness.send(pressSeq(3, 1), releaseSeq(3, 1), "\x1b[O");
				await harness.draw();
				harness.stop();
				assert.deepStrictEqual(harness.tui.terminal.writes.filter((write) => write.includes("\x1b]22;")), []);
			});
		}
	});

	it("decides when it starts whether it runs in a multiplexer, for mouse tracking and pointer shapes alike", async (t) => {
		const harness = setup(t, 40, 10);
		await harness.start(boxAt(30, 5, "pointer"));
		process.env["TMUX"] = "1";
		await harness.move(2, 1);
		assert.deepStrictEqual(harness.oscSince(0), [osc("pointer")]);

		harness.tui.stop();
		const mark = harness.mark();
		await harness.tui.start();
		await harness.draw();
		await harness.move(3, 1);
		const restarted = harness.tui.terminal.writes.slice(mark).join("");
		assert.ok(restarted.includes("\x1b[?1002h") && !restarted.includes("\x1b[?1003h"));
		assert.deepStrictEqual(harness.oscSince(mark), []);
	});

	it("does not switch to text when pressing and dragging on userSelect none, Image, or Dialog backdrop", async (t) => {
		await t.test("userSelect none box", async (sub) => {
			const harness = setup(sub, 40, 12);
			const unselectable = boxAt(24, 2);
			unselectable.style.userSelect = "none";
			unselectable.append(new TextBlock("unselectable alpha"), new TextBlock("unselectable beta"));
			await harness.start(unselectable, new TextBlock("selectable below"));

			await harness.move(2, 0);
			assert.deepStrictEqual(harness.oscSince(0), [osc("default")]);

			const gestureMark = harness.mark();
			harness.send(pressSeq(2, 0));
			await harness.draw();
			harness.send(dragSeq(6, 1), dragSeq(8, 1));
			await harness.draw();
			harness.send(releaseSeq(8, 1));
			await harness.draw();
			assert.deepStrictEqual(harness.oscSince(gestureMark), []);
		});

		await t.test("Image", async (sub) => {
			const harness = setup(sub, 40, 12);
			const image = new Image();
			image.alt = "picture";
			Object.assign(image.style, { width: 20, height: 3, cursor: "grab" });
			const holder = boxAt(24, 5);
			holder.append(image);
			await harness.start(holder);

			await harness.move(2, 1);
			assert.deepStrictEqual(harness.oscSince(0), [osc("grab")]);

			const gestureMark = harness.mark();
			harness.send(pressSeq(2, 1));
			await harness.draw();
			harness.send(dragSeq(6, 2), dragSeq(8, 1));
			await harness.draw();
			harness.send(releaseSeq(8, 1));
			await harness.draw();
			assert.deepStrictEqual(harness.oscSince(gestureMark), []);
		});

		await t.test("Dialog backdrop", async (sub) => {
			const harness = setup(sub, 40, 12);
			const dialog = new Dialog();
			dialog.append(boxAt(10, 3, "pointer"));
			await harness.start(dialog);
			dialog.showModal();
			await harness.draw();

			const dialogRect = dialog.getBoundingClientRect();
			assert.ok(dialogRect.x > 2 && dialogRect.y > 2, `dialog away from origin: ${JSON.stringify(dialogRect)}`);
			await harness.move(0, 0);
			assert.deepStrictEqual(harness.oscSince(0).at(-1), osc("default"));

			const gestureMark = harness.mark();
			harness.send(pressSeq(0, 0));
			await harness.draw();
			harness.send(dragSeq(1, 1), dragSeq(2, 1));
			await harness.draw();
			harness.send(releaseSeq(2, 1));
			await harness.draw();
			assert.deepStrictEqual(harness.oscSince(gestureMark), []);
		});
	});

	it("does not flash text on a Span.href click without dragging", async (t) => {
		const harness = setup(t, 40, 10);
		const link = new Span("clickable link");
		link.href = "https://example.com";
		const block = new TextBlock();
		block.append(link);
		await harness.start(block);
		const linkX = harness.tui.screen()[0]!.indexOf("clickable");
		assert.ok(linkX >= 0);

		await harness.move(linkX + 2, 0);
		assert.deepStrictEqual(harness.oscSince(0), [osc("pointer")]);

		const clickMark = harness.mark();
		harness.send(pressSeq(linkX + 2, 0));
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(clickMark), []);
		harness.send(releaseSeq(linkX + 2, 0));
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(clickMark), []);
	});

	it("shows text over the whole box of Input and TextArea, borders included, and keeps explicit cursor until drag selects", async (t) => {
		const harness = setup(t, 50, 16);
		const input = new Input();
		Object.assign(input.style, { width: 16, height: 3, borderStyle: "solid", flexShrink: 0 });
		input.value = "hello";
		const textArea = new TextArea();
		Object.assign(textArea.style, { width: 16, height: 5, borderStyle: "solid", flexShrink: 0 });
		textArea.value = "first line\nsecond";
		const column = new Box();
		column.style.flexDirection = "column";
		column.append(input, textArea);
		await harness.start(column);

		const inputRect = input.getBoundingClientRect();
		const inputContentX = inputRect.x + 2;
		const inputContentY = inputRect.y + 1;
		const areaRect = textArea.getBoundingClientRect();
		const areaContentX = areaRect.x + 2;
		const areaContentY = areaRect.y + 1;
		const cells: Array<readonly [number, number]> = [
			[inputRect.x, inputRect.y],
			[inputRect.x + 5, inputRect.y],
			[inputRect.x + inputRect.width - 1, inputRect.y + 1],
			[inputRect.x, inputRect.y + 1],
			[inputRect.x + 5, inputRect.y + inputRect.height - 1],
			[inputContentX, inputContentY],
			[inputRect.x + inputRect.width - 2, inputContentY],
			[areaRect.x + 5, areaRect.y],
			[areaRect.x + 5, areaRect.y + areaRect.height - 1],
			[areaRect.x, areaRect.y + 2],
			[areaRect.x + areaRect.width - 1, areaRect.y + 2],
			[areaContentX, areaContentY],
			[areaContentX, areaContentY + 1],
		];
		const outsideX = inputRect.x + inputRect.width + 10;
		for (const [x, y] of cells) {
			await harness.move(outsideX, 0);
			const mark = harness.mark();
			await harness.move(x, y);
			assert.deepStrictEqual(harness.oscSince(mark), [osc("text")], `cell ${x},${y}`);
		}
		const borderMark = harness.mark();
		harness.send(pressSeq(inputRect.x, inputRect.y), releaseSeq(inputRect.x, inputRect.y));
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(borderMark), []);

		input.style.cursor = "not-allowed";
		await harness.move(inputContentX, inputContentY);
		assert.deepStrictEqual(harness.oscSince(0).at(-1), osc("not-allowed"));
		const inputPressMark = harness.mark();
		harness.send(pressSeq(inputContentX, inputContentY));
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(inputPressMark), []);

		const inputDragMark = harness.mark();
		harness.send(dragSeq(inputRect.x + 8, inputContentY));
		await harness.draw();
		assert.notStrictEqual(input.selectionStart, input.selectionEnd);
		assert.deepStrictEqual(harness.oscSince(inputDragMark), [osc("text")]);

		const inputReleaseMark = harness.mark();
		harness.send(releaseSeq(inputRect.x + 8, inputContentY));
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(inputReleaseMark), [osc("not-allowed")]);

		textArea.style.cursor = "help";
		await harness.move(areaContentX, areaContentY);
		assert.deepStrictEqual(harness.oscSince(0).at(-1), osc("help"));
		const areaPressMark = harness.mark();
		harness.send(pressSeq(areaContentX, areaContentY));
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(areaPressMark), []);

		const areaDragMark = harness.mark();
		harness.send(dragSeq(areaRect.x + 8, areaContentY));
		await harness.draw();
		assert.notStrictEqual(textArea.selectionStart, textArea.selectionEnd);
		assert.deepStrictEqual(harness.oscSince(areaDragMark), [osc("text")]);

		const areaReleaseMark = harness.mark();
		harness.send(releaseSeq(areaRect.x + 8, areaContentY));
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(areaReleaseMark), [osc("help")]);
	});

	it("keeps text cursor through secondary press and release while dragging a text selection until primary release", async (t) => {
		const harness = setup(t, 40, 12);
		const root = new Box();
		root.style.flexDirection = "column";
		root.append(new TextBlock("hello world"), boxAt(12, 4, "pointer"));
		await harness.start(root);

		await harness.move(1, 0);
		harness.send(pressSeq(1, 0));
		harness.send(dragSeq(4, 2));
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(0).at(-1), osc("text"));

		const secondaryMark = harness.mark();
		harness.send(rightPressSeq(4, 2));
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(secondaryMark), []);

		harness.send(rightReleaseSeq(4, 2));
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(secondaryMark), []);

		harness.send(dragSeq(6, 2));
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(secondaryMark), []);

		const primaryReleaseMark = harness.mark();
		harness.send(releaseSeq(6, 2));
		await harness.draw();
		assert.deepStrictEqual(harness.oscSince(primaryReleaseMark), [osc("pointer")]);
	});

	it("shows default on nowrap wide-character clip and wide-character or Tab ellipsis trailing blanks", async (t) => {
		const harness = setup(t);
		const clippedWide = new TextBlock("ab中");
		Object.assign(clippedWide.style, { width: 3, flexShrink: 0, textWrap: "nowrap", textOverflow: "clip" });
		const ellipsisWide = new TextBlock("ab中cd");
		Object.assign(ellipsisWide.style, { width: 4, flexShrink: 0, textWrap: "nowrap", textOverflow: "ellipsis" });
		const ellipsisTab = new TextBlock("a\tbc");
		Object.assign(ellipsisTab.style, { width: 4, flexShrink: 0, textWrap: "nowrap", textOverflow: "ellipsis" });
		const root = new Box();
		root.style.flexDirection = "column";
		root.append(clippedWide, ellipsisWide, ellipsisTab);
		await harness.start(root);

		const screen = harness.tui.screen();
		assert.strictEqual(screen[0], "ab");
		assert.strictEqual(screen[1], "ab…");
		assert.strictEqual(screen[2], "a…");

		const cases: Array<{ row: number; textCols: readonly number[]; blankCols: readonly number[] }> = [
			{ row: 0, textCols: [0, 1], blankCols: [2] },
			{ row: 1, textCols: [0, 1, 2], blankCols: [3] },
			{ row: 2, textCols: [0, 1], blankCols: [2, 3] },
		];
		for (const { row, textCols, blankCols } of cases) {
			const resetBlankX = blankCols[0]!;
			const resetTextX = textCols[0]!;
			for (const column of textCols) {
				await harness.move(resetBlankX, row);
				const textMark = harness.mark();
				await harness.move(column, row);
				assert.deepStrictEqual(harness.oscSince(textMark), [osc("text")], `row ${row} col ${column}`);
			}
			for (const column of blankCols) {
				await harness.move(resetTextX, row);
				const blankMark = harness.mark();
				await harness.move(column, row);
				assert.deepStrictEqual(harness.oscSince(blankMark), [osc("default")], `row ${row} col ${column}`);
			}
		}
	});

	it("shows over an ellipsis the shape of the text it belongs to, and default over the rows a lineClamp hides", async (t) => {
		const harness = setup(t, 20, 4);
		const command = new Span("npm test\nnpm run lint");
		command.style.cursor = "pointer";
		const clamped = new TextBlock();
		clamped.append(command);
		Object.assign(clamped.style, { lineClamp: 1, flexGrow: 1 });
		const row = new Box();
		row.style.flexDirection = "row";
		row.append(clamped, boxAt(1, 3));
		const shown = new Span("aaaaaaaaa");
		shown.style.cursor = "pointer";
		const hidden = new Span("bbbbb");
		hidden.style.cursor = "grab";
		const cut = new TextBlock();
		cut.append(shown, hidden);
		Object.assign(cut.style, { width: 10, flexShrink: 0, textWrap: "nowrap", textOverflow: "ellipsis" });
		const root = new Box();
		root.append(row, cut);
		await harness.start(root);
		assert.deepStrictEqual(harness.tui.screen(), ["npm test…", "", "", "aaaaaaaaa…"]);

		const shapes: string[][] = [];
		for (const [x, y] of [[8, 0], [2, 1], [8, 0], [9, 0], [9, 3]] as const) {
			const mark = harness.mark();
			await harness.move(x, y);
			shapes.push(harness.oscSince(mark));
		}
		assert.deepStrictEqual(shapes, [[osc("pointer")], [osc("default")], [osc("pointer")], [osc("default")], [osc("pointer")]]);
	});

	it("shows default over an auto DOM scrollbar painted above an absolute cursor:pointer child", async (t) => {
		const harness = setup(t, 40, 12);
		const view = new ScrollView();
		Object.assign(view.style, { width: 20, height: 6, scrollbarWidth: "auto", flexShrink: 0 });
		view.append(new TextBlock(Array.from({ length: 40 }, (_, index) => `row ${index}`).join("\n")));
		const coverBox = boxAt(20, 6, "pointer");
		Object.assign(coverBox.style, { position: "absolute", left: 0, top: 0 });
		view.append(coverBox);
		await harness.start(view);

		const viewRect = view.getBoundingClientRect();
		const contentX = viewRect.x + 2;
		const contentY = viewRect.y + 1;
		const bar = barCells(view);
		await harness.move(contentX, contentY);
		assert.deepStrictEqual(harness.oscSince(0), [osc("pointer")]);

		const thumbMark = harness.mark();
		await harness.move(...bar.thumb);
		assert.deepStrictEqual(harness.oscSince(thumbMark), [osc("default")]);
		assert.strictEqual(harness.tui.cell(bar.thumb[0], bar.thumb[1]).chars, "┃");

		await harness.move(contentX, contentY);
		assert.ok(bar.track, "auto scrollbar track visible");
		const trackMark = harness.mark();
		await harness.move(...bar.track);
		assert.deepStrictEqual(harness.oscSince(trackMark), [osc("default")]);
		assert.strictEqual(harness.tui.cell(bar.track[0], bar.track[1]).chars, "│");
	});

	it("resolves AnsiComponentElement text bounds, links, search-open scrollbar and auto scrollbar drags", async (t) => {
		await t.test("legacyTextAt ignores right scrollbar, HStack right column and outer border", async (sub) => {
			const harness = setup(sub, 40, 12);
			const left = new StaticLines(["hi  ", "", "third line"]);
			const right = new StaticLines(["right text", "second right", "third right"]);
			const rowStack = new HStack([
				{ component: left, basis: 12, shrink: 0 },
				{ component: right, basis: 20, shrink: 0 },
			]);
			const view = new LegacyScrollView(rowStack, { scrollbar: "always", primary: true });
			const frameBox = new LegacyBox({ border: true });
			frameBox.addChild(view);
			harness.tui.host.setLayoutRoot(frameBox);
			await harness.start();

			const screen = harness.tui.screen();
			const hiRow = screen.findIndex((line) => line.includes("hi"));
			assert.ok(hiRow >= 0);
			const hiX = screen[hiRow]!.indexOf("hi");
			const rightX = screen[hiRow]!.indexOf("right text");
			assert.ok(hiX + 4 < rightX, `gap between columns: ${screen[hiRow]}`);
			assert.strictEqual(harness.tui.cell(0, hiRow).chars, "│");
			const barColumn = screen[hiRow]!.indexOf("┃");
			assert.ok(barColumn > rightX);

			await harness.move(hiX + 1, hiRow);
			assert.deepStrictEqual(harness.oscSince(0), [osc("text")]);

			await harness.move(hiX + 1, hiRow);
			let mark = harness.mark();
			await harness.move(hiX + 4, hiRow);
			assert.deepStrictEqual(harness.oscSince(mark), [osc("default")]);

			const emptyRow = screen.findIndex((line) => line.includes("second right"));
			assert.ok(emptyRow > hiRow && hiX + 2 < rightX);
			await harness.move(hiX + 1, hiRow);
			mark = harness.mark();
			await harness.move(hiX + 2, emptyRow);
			assert.deepStrictEqual(harness.oscSince(mark), [osc("default")]);

			await harness.move(hiX + 1, hiRow);
			const thirdRow = screen.findIndex((line) => line.includes("third line"));
			assert.ok(thirdRow > emptyRow);
			mark = harness.mark();
			await harness.move(hiX + "third line".length, thirdRow);
			assert.deepStrictEqual(harness.oscSince(mark), [osc("default")]);

			await harness.move(hiX + 1, hiRow);
			mark = harness.mark();
			await harness.move(barColumn, hiRow);
			assert.deepStrictEqual(harness.oscSince(mark), [osc("default")]);

			mark = harness.mark();
			await harness.move(0, hiRow);
			assert.deepStrictEqual(harness.oscSince(mark), []);
		});

		await t.test("outer cursor default does not override inner OSC 8 link", async (sub) => {
			const harness = setup(sub, 40, 10);
			const linkLine = `\x1b]8;;https://example.com\x1b\\visit\x1b]8;;\x1b\\ plain`;
			const legacy = new LegacyScrollView(new StaticLines([linkLine, "plain row"]), {
				primary: true,
				scrollbar: "hidden",
			});
			harness.tui.host.setLayoutRoot(legacy);
			await harness.start();
			const legacyElement = harness.tui.host.elementOf(legacy);
			assert.ok(legacyElement);
			legacyElement.style.cursor = "default";
			await harness.draw();

			const visitX = harness.tui.screen()[0]!.indexOf("visit");
			const plainX = harness.tui.screen()[0]!.indexOf("plain");
			assert.ok(visitX >= 0 && plainX > visitX);

			await harness.move(plainX + 1, 0);
			assert.deepStrictEqual(harness.oscSince(0), [osc("default")]);

			const mark = harness.mark();
			await harness.move(visitX + 1, 0);
			assert.deepStrictEqual(harness.oscSince(mark), [osc("pointer")]);
		});

		await t.test("scrollbar still shows default with SearchBoxElement open", async (sub) => {
			const harness = setup(sub, 40, 12);
			const lines = Array.from({ length: 40 }, (_, index) => `alpha row ${index}`);
			const legacy = new LegacyScrollView(new StaticLines(lines), { primary: true, scrollbar: "always" });
			harness.tui.host.setLayoutRoot(legacy);
			await harness.start();

			harness.send("\x06");
			await harness.tui.flush();
			await harness.draw();
			const screen = harness.tui.screen();
			assert.ok(
				screen.some((line) => line.includes("Find in transcript")),
				`search box visible:\n${screen.join("\n")}`,
			);

			let barCell: [number, number] | undefined;
			for (let rowIndex = 0; rowIndex < screen.length && !barCell; rowIndex++) {
				for (let colIndex = 0; colIndex < harness.tui.terminal.columns; colIndex++) {
					const ch = harness.tui.cell(colIndex, rowIndex).chars;
					if ((ch === "│" || ch === "┃") && hitTest(harness.tui.document, colIndex, rowIndex)?.layer === undefined) {
						barCell = [colIndex, rowIndex];
						break;
					}
				}
			}
			assert.ok(barCell, "scrollbar track visible outside the search box");
			const textY = screen.findIndex((line) => line.includes("alpha row"));
			assert.ok(textY >= 0);

			await harness.move(1, textY);
			assert.deepStrictEqual(harness.oscSince(0), [osc("text")]);
			const mark = harness.mark();
			await harness.move(barCell[0], barCell[1]);
			assert.deepStrictEqual(harness.oscSince(mark), [osc("default")]);
		});

		await t.test("auto legacy scrollbar same-frame move+press drag and mid-drag wheel keep default", async (sub) => {
			const lines = Array.from({ length: 40 }, (_, index) => `legacy row ${index}`);
			const legacy = new LegacyScrollView(new StaticLines(lines), { primary: true, scrollbar: "auto" });
			const harness = setup(sub, 40, 12);
			harness.tui.host.setLayoutRoot(legacy);
			await harness.start();
			assert.strictEqual(legacy.isScrollbarVisible, false, "auto scrollbar starts hidden");

			const barColumn = harness.tui.terminal.columns - 1;
			await harness.move(2, 1);
			assert.deepStrictEqual(harness.oscSince(0), [osc("text")]);

			const gestureMark = harness.mark();
			harness.send(moveSeq(barColumn, 1), pressSeq(barColumn, 1));
			await harness.draw();
			harness.send(dragSeq(4, 5), dragSeq(6, 6));
			await harness.draw();
			assert.deepStrictEqual(harness.oscSince(gestureMark), [osc("default")]);

			const wheelMark = harness.mark();
			harness.send(wheelDownSeq(6, 6));
			harness.send(dragSeq(7, 7));
			await harness.draw();
			assert.deepStrictEqual(harness.oscSince(wheelMark), []);

			assert.notStrictEqual(harness.tui.cell(7, 7).chars, " ");
			const releaseMark = harness.mark();
			harness.send(releaseSeq(7, 7));
			await harness.draw();
			assert.deepStrictEqual(harness.oscSince(releaseMark), [osc("text")]);
		});

		await t.test("directly appended AnsiComponentElement OSC 8 link keeps pointer under outer default", async (sub) => {
			const harness = setup(sub, 40, 10);
			const container = boxAt(30, 3, "default");
			const linkLine = "\x1b]8;;https://example.com\x1b\\visit\x1b]8;;\x1b\\ plain";
			container.append(new AnsiComponentElement(new StaticLines([linkLine])));
			await harness.start(container);

			const mark = harness.mark();
			await harness.move(1, 0);
			assert.deepStrictEqual(harness.oscSince(mark), [osc("pointer")]);
		});
	});
});
