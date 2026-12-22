import assert from "node:assert";
import { after, before, describe, it } from "node:test";
import { Box } from "../src/components/box.ts";
import { HStack } from "../src/components/h-stack.ts";
import { Image } from "../src/components/image.ts";
import { ScrollView } from "../src/components/scroll-view.ts";
import { VStack } from "../src/components/v-stack.ts";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { AnsiComponentElement, DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { renderElementToAnsiLines } from "../src/dom/document.ts";
import { Box as ElementBox, CellCanvas, type PaintContext, ScrollView as ElementScrollView } from "../src/dom/element.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { Image as ImageElement } from "../src/dom/image.ts";
import { Popover } from "../src/dom/popover.ts";
import { TextBlock } from "../src/dom/text.ts";
import {
	encodeKitty,
	getCellDimensions,
	registerKittyImageMetadata,
	resetCapabilitiesCache,
	setCapabilities,
	setCellDimensions,
	type TerminalCapabilities,
} from "../src/terminal-image.ts";
import type { Component } from "../src/tui.ts";
import { type AltScreenTuiBase, MAX_CACHED_OFFSCREEN_KITTY_IMAGES, TuiAltScreen } from "../src/tui-alt-screen.ts";
import { TuiDomScreen } from "../src/tui-dom-screen.ts";
import { visibleWidth } from "../src/utils.ts";
import { RecordingTerminal, TestTui } from "./test-tui.ts";
import type { VirtualTerminalCell } from "./virtual-terminal.ts";

const COLUMNS = 30;
const ROWS = 12;
const IMAGE_COUNT = MAX_CACHED_OFFSCREEN_KITTY_IMAGES + 4;
const FIRST_IMAGE_ID = 7100;
const KITTY: TerminalCapabilities = { images: "kitty", trueColor: true, hyperlinks: true };
const ITERM2: TerminalCapabilities = { images: "iterm2", trueColor: true, hyperlinks: true };

class Lines implements Component {
	private lines: readonly string[];

	constructor(lines: readonly string[]) {
		this.lines = lines;
	}

	setLines(lines: readonly string[]): void {
		this.lines = lines;
	}

	render(): readonly string[] {
		return this.lines;
	}

	invalidate(): void {}
}

function imageLines(index: number): string[] {
	const imageId = FIRST_IMAGE_ID + index;
	return [encodeKitty("AAAA", { columns: 4, rows: 3, imageId, moveCursor: false }), "", ""];
}

interface Fixture {
	readonly root: Component;
	readonly transcript: ScrollView;
	readonly messages: Lines[];
	readonly beside: Lines;
}

function buildFixture(): Fixture {
	const messages: Lines[] = [];
	const entries: Component[] = [];
	for (let index = 0; index < IMAGE_COUNT; index++) {
		const message = new Lines([`message ${index}`]);
		messages.push(message);
		entries.push(message);
		const image = new Lines(imageLines(index));
		if (index % 3 !== 0) {
			entries.push(image);
			continue;
		}
		const box = new Box({ border: true, padding: { left: 1 } });
		box.addChild(image);
		entries.push(box);
	}
	const transcript = new ScrollView(new VStack(entries), { follow: "end", primary: true, scrollbar: "always" });
	const beside = new Lines(["beside", "the", "image"]);
	const footer = new HStack([
		{ component: new Lines(imageLines(IMAGE_COUNT)), basis: 5, shrink: 0 },
		{ component: beside, basis: 0, grow: 1 },
	]);
	const root = new VStack([
		{ component: transcript, basis: 0, grow: 1, minSize: 1 },
		{ component: footer, basis: "auto" },
	]);
	return { root, transcript, messages, beside };
}

class MessageCanvas extends CellCanvas {
	static override readonly reportsLayoutChanges = true;
	lines: readonly string[];

	constructor(lines: readonly string[]) {
		super();
		this.lines = lines;
	}

	setLines(lines: readonly string[]): void {
		this.lines = lines;
		this.requestLayout();
	}

	protected override measureWidth(): number {
		return Math.max(0, ...this.lines.map((line) => visibleWidth(line)));
	}

	protected override measureHeight(): number {
		return this.lines.length;
	}

	protected override paint(context: PaintContext): void {
		this.lines.forEach((line, y) => context.writeLine(parseAnsiLine(line), 0, y));
	}
}

class MountedTranscript implements DomComponent {
	readonly box = new ElementBox();
	renders = 0;
	private readonly parts: readonly (MessageCanvas | Lines)[];
	private readonly indent: string;

	constructor(parts: readonly (MessageCanvas | Lines)[], indent: number) {
		this.parts = parts;
		this.indent = " ".repeat(indent);
		this.box.style.paddingLeft = indent;
		this.box.append(...parts.map((part) => (part instanceof Lines ? new AnsiComponentElement(part) : part)));
	}

	[DOM_ELEMENT](): ElementBox {
		return this.box;
	}

	render(): readonly string[] {
		this.renders++;
		const lines = this.parts.flatMap((part) => (part instanceof Lines ? part.render() : part.lines));
		return lines.map((line) => this.indent + line);
	}

	invalidate(): void {}
}

interface MountedFixture {
	readonly root: Component;
	readonly transcript: ScrollView;
	readonly content: MountedTranscript;
	readonly messages: MessageCanvas[];
}

function buildMountedFixture(indent = 0): MountedFixture {
	const messages: MessageCanvas[] = [];
	const parts: (MessageCanvas | Lines)[] = [];
	for (let index = 0; index < IMAGE_COUNT; index++) {
		const message = new MessageCanvas([`message ${index}`]);
		messages.push(message);
		parts.push(message, new Lines(imageLines(index)));
	}
	const content = new MountedTranscript(parts, indent);
	const transcript = new ScrollView(content, { follow: "end", primary: true, scrollbar: "hidden" });
	const root = new VStack([{ component: transcript, basis: 0, grow: 1, minSize: 1 }]);
	return { root, transcript, content, messages };
}

class LabeledImage implements DomComponent {
	readonly box = new ElementBox();

	constructor() {
		const label = new TextBlock("AB");
		label.style.width = 2;
		this.box.style.flexDirection = "row";
		const image = new AnsiComponentElement(new Lines(imageLines(IMAGE_COUNT)));
		image.style.flexGrow = 1;
		this.box.append(label, image);
	}

	[DOM_ELEMENT](): ElementBox {
		return this.box;
	}

	render(width: number): readonly string[] {
		return renderElementToAnsiLines(this.box, width);
	}

	invalidate(): void {}
}

function buildLabeledImageFixture(): { readonly root: Component } {
	const transcript = new ScrollView(new LabeledImage(), { follow: "end", primary: true, scrollbar: "hidden" });
	return { root: new VStack([{ component: transcript, basis: 0, grow: 1, minSize: 1 }]) };
}

interface ITerm2Fixture {
	readonly root: Component;
	readonly transcript: ScrollView;
}

function buildITerm2Fixture(): ITerm2Fixture {
	const image = "\x1b]1337;File=inline=1;width=2;height=auto:AAAA\x07";
	const lines = Array.from({ length: ROWS * 2 }, (_, index) => `line ${index}`);
	const transcript = new ScrollView(new Lines([image, "", "", ...lines]), {
		follow: "end",
		primary: true,
		scrollbar: "always",
	});
	const component = new Image("AAAA", "image/png", { fallbackColor: (text) => text }, { filename: "example.png" });
	const root = new VStack([
		{ component: transcript, basis: 0, grow: 1, minSize: 1 },
		{ component, basis: "auto" },
	]);
	return { root, transcript };
}

interface Side<F> {
	readonly terminal: RecordingTerminal;
	readonly tui: AltScreenTuiBase;
	readonly fixture: F;
}

function createSide<F extends { readonly root: Component }>(host: "alt" | "dom", fixture: F): Side<F> {
	const terminal = new RecordingTerminal(COLUMNS, ROWS, { matchVisibleWidth: true });
	const tui = host === "alt" ? new TuiAltScreen(terminal) : new TuiDomScreen(terminal);
	tui.setLayoutRoot(fixture.root);
	tui.start();
	return { terminal, tui, fixture };
}

function imageCommands(output: string): string[] {
	const commands: string[] = [];
	let row = "none";
	const pattern = /\x1b\[(\d+);\d+H|\x1b\[2J|\x1b_G[^\x1b]*\x1b\\|\x1b\]1337;File=[^\x07]*\x07/g;
	for (const match of output.matchAll(pattern)) {
		const [sequence, cursorRow] = match;
		if (cursorRow !== undefined) {
			row = cursorRow;
		} else if (sequence === "\x1b[2J") {
			commands.push("clear screen");
		} else {
			const erasedAfter = output.slice(match.index + sequence.length).split("\x1b[2K").length - 1;
			commands.push(`row ${row}, ${erasedAfter} rows erased after: ${sequence}`);
		}
	}
	return commands;
}

function cellsOf(side: Side<unknown>): VirtualTerminalCell[][] {
	const { terminal } = side;
	return Array.from({ length: terminal.rows }, (_, row) =>
		Array.from({ length: terminal.columns }, (_, column) => terminal.getCell(column, row)),
	);
}

class Pair<F extends { readonly root: Component }> {
	readonly alt: Side<F>;
	readonly dom: Side<F>;
	private written = { alt: 0, dom: 0 };

	constructor(build: () => F, capabilities: TerminalCapabilities) {
		setCapabilities(capabilities);
		this.alt = createSide("alt", build());
		setCapabilities(capabilities);
		this.dom = createSide("dom", build());
	}

	async step(where: string, act: (side: Side<F>) => void): Promise<void> {
		for (const side of [this.alt, this.dom]) {
			act(side);
			side.tui.renderNow();
		}
		await this.compare(where);
	}

	async stop(): Promise<void> {
		for (const side of [this.alt, this.dom]) side.tui.stop();
		await this.compare("stop");
	}

	private async compare(where: string): Promise<void> {
		await this.alt.terminal.flush();
		await this.dom.terminal.flush();
		const alt = this.alt.terminal.writes.slice(this.written.alt);
		const dom = this.dom.terminal.writes.slice(this.written.dom);
		this.written = { alt: this.alt.terminal.writes.length, dom: this.dom.terminal.writes.length };
		assert.deepStrictEqual(dom.flatMap(imageCommands), alt.flatMap(imageCommands), `${where}: image commands`);
		const screen = (side: Side<F>) => side.terminal.getViewport().map((line) => line.trimEnd());
		assert.deepStrictEqual(screen(this.dom), screen(this.alt), `${where}: screen`);
		assert.deepStrictEqual(cellsOf(this.dom), cellsOf(this.alt), `${where}: cells`);
	}
}

describe("TuiDomScreen images", () => {
	before(() => {
		for (let index = 0; index <= IMAGE_COUNT; index++) {
			registerKittyImageMetadata({ imageId: FIRST_IMAGE_ID + index, columns: 4, rows: 3, widthPx: 100, heightPx: 100 });
		}
	});
	after(() => resetCapabilitiesCache());

	it("uploads, places, reuses, evicts and deletes Kitty images as TuiAltScreen does", async () => {
		const pair = new Pair(buildFixture, KITTY);
		await pair.step("first frame", () => {});
		assert.ok(pair.alt.terminal.writes.some((write) => write.includes("\x1b_Ga=T")));

		await pair.step("scroll an image partly above the transcript", (side) => side.fixture.transcript.scrollBy(-2));
		await pair.step("content above the images grows", (side) =>
			side.fixture.messages[IMAGE_COUNT - 2]!.setLines(["message", "grown"]),
		);
		await pair.step("text beside an image changes", (side) => side.fixture.beside.setLines(["beside", "a", "change"]));
		for (let page = 1; pair.alt.fixture.transcript.scrollTop > 0; page++) {
			await pair.step(`scroll up, page ${page}`, (side) => side.fixture.transcript.scrollBy(-9));
		}
		assert.ok(pair.alt.terminal.writes.some((write) => write.includes("\x1b_Ga=d,d=I")));
		await pair.step("scroll to the end", (side) => side.fixture.transcript.scrollToEnd());
		await pair.step("resize", (side) => side.terminal.resize(COLUMNS + 4, ROWS + 2));
		await pair.step("forced full redraw", (side) => side.tui.requestRender(true));
		await pair.stop();
	});

	it("places the images of legacy components in an element tree as TuiAltScreen places the same lines", async () => {
		const pair = new Pair(buildMountedFixture, KITTY);
		await pair.step("first frame", () => {});
		assert.ok(pair.dom.terminal.writes.some((write) => write.includes("\x1b_Ga=T")));

		await pair.step("scroll an image partly above the transcript", (side) => side.fixture.transcript.scrollBy(-2));
		const cropped = /\x1b_G[^;]*,y=\d+,h=\d+,r=2;/;
		assert.match(pair.dom.terminal.writes.at(-1) ?? "", cropped, "crops the image cut off at the top");
		await pair.step("a message above the images grows", (side) =>
			side.fixture.messages[IMAGE_COUNT - 2]!.setLines(["message", "grown"]),
		);
		for (let page = 1; pair.alt.fixture.transcript.scrollTop > 0; page++) {
			await pair.step(`scroll up, page ${page}`, (side) => side.fixture.transcript.scrollBy(-9));
		}
		await pair.step("scroll to the end", (side) => side.fixture.transcript.scrollToEnd());
		await pair.step("resize", (side) => side.terminal.resize(COLUMNS + 4, ROWS + 2));
		await pair.stop();
	});

	it("crops the image an element tree shows at a column without rendering the tree as lines", async () => {
		const pair = new Pair(() => buildMountedFixture(2), KITTY);
		await pair.step("first frame", () => {});
		await pair.step("scroll an image partly above the transcript", (side) => side.fixture.transcript.scrollBy(-2));
		const cropped = /\x1b\[\d+;3H\x1b_G[^;]*,y=\d+,h=\d+,r=2;/;
		assert.match(pair.dom.terminal.writes.at(-1) ?? "", cropped, "crops the image cut off at the top in its column");
		await pair.step("a message above the images grows", (side) =>
			side.fixture.messages[IMAGE_COUNT - 2]!.setLines(["message", "grown"]),
		);
		await pair.step("scroll up a line", (side) => side.fixture.transcript.scrollBy(-1));
		await pair.step("resize", (side) => side.terminal.resize(COLUMNS + 4, ROWS + 2));
		assert.strictEqual(pair.dom.fixture.content.renders, 0);
		await pair.stop();
	});

	it("draws the images in overlays and hides the images overlays cover as TuiAltScreen does", async () => {
		const imageId = FIRST_IMAGE_ID + IMAGE_COUNT + 1;
		registerKittyImageMetadata({ imageId, columns: 4, rows: 3, widthPx: 100, heightPx: 100 });
		const image = encodeKitty("AAAA", { columns: 4, rows: 3, imageId, moveCursor: false });
		const pair = new Pair(buildFixture, KITTY);
		await pair.step("first frame", () => {});
		await pair.step("an overlay over an image", (side) => {
			side.tui.showOverlay(new Lines(["PANEL", "PANEL"]), { row: 8, col: 0, width: 8 });
		});
		await pair.step("an overlay holding an image", (side) => {
			side.tui.showOverlay(new Lines([image, "", "caption"]), { row: 3, col: 10, width: 12 });
		});
		assert.ok(pair.alt.terminal.writes.at(-1)?.includes(`i=${imageId};`));
		await pair.step("hide the overlay holding the image", (side) => side.tui.hideOverlay());
		await pair.step("hide the overlay over an image", (side) => side.tui.hideOverlay());
		await pair.stop();
	});

	it("keeps the text an element paints on the row of an image as TuiAltScreen does", async () => {
		const pair = new Pair(buildLabeledImageFixture, KITTY);
		await pair.step("first frame", () => {});
		assert.ok(pair.dom.terminal.writes.some((write) => write.includes("\x1b_Ga=T")));
		assert.ok(pair.dom.terminal.getViewport().some((line) => line.startsWith("AB")));
		await pair.stop();
	});

	it("draws an overlay on the rows of an image beside it, and the image after it", async () => {
		setCapabilities(KITTY);
		const { terminal, tui } = createSide("dom", buildFixture());
		tui.renderNow();
		tui.showOverlay(new Lines(["PANEL"]), { row: ROWS - 3, col: 12, width: 8 });
		tui.renderNow();
		await terminal.flush();
		const frame = terminal.writes.at(-1) ?? "";
		assert.ok(terminal.getViewport()[ROWS - 3]?.includes("PANEL"));
		const placement = `\x1b_Ga=p,q=2,C=1,c=4,r=3,i=${FIRST_IMAGE_ID + IMAGE_COUNT}\x1b\\`;
		assert.strictEqual(imageCommands(frame).at(-1), `row ${ROWS - 2}, 0 rows erased after: ${placement}`);
		tui.stop();
	});

	it("keeps an image that the scroll-to-end indicator or a flash draws over, as TuiAltScreen does", async () => {
		setCapabilities(KITTY);
		const transcript = new ScrollView(new Lines(["top", ...imageLines(0), "bottom"]), {
			follow: "end",
			primary: true,
			scrollbar: "hidden",
		});
		const tui = new TestTui(10, 4, { scrollToEndIndicator: () => "jump" });
		await tui.start();
		tui.host.setLayoutRoot(new VStack([{ component: transcript, basis: 0, grow: 1, minSize: 1 }]));
		await tui.draw();

		tui.host.flash("copied");
		assert.strictEqual((await tui.draw())[0], "   copied");
		assert.match(tui.writes.at(-1)!, /\x1b\[1;1H\x1b_Ga=p,q=2,C=1,c=4,r=3,i=\d+\x1b\\/);
		transcript.scrollBy(-1);
		assert.strictEqual((await tui.draw())[3], "   jump");
		assert.match(tui.writes.at(-1)!, /\x1b\[2;1H\x1b_Ga=p,q=2,C=1,c=4,r=3,i=\d+\x1b\\/);
		tui.stop();
	});

	it("shows iTerm2 images as text and clears raw ones that move as TuiAltScreen does", async () => {
		const pair = new Pair(buildITerm2Fixture, ITERM2);
		await pair.step("first frame", () => {});
		assert.ok(pair.alt.terminal.getViewport().some((line) => line.includes("[Image:")));
		await pair.step("scroll to the raw image", (side) => side.fixture.transcript.scrollToStart());
		await pair.step("scroll the raw image away", (side) => side.fixture.transcript.scrollBy(1));
		const lastFrame = pair.alt.terminal.writes.findLast(
			(write) => write.startsWith("\x1b[?2026h") && write.endsWith("\x1b[?2026l"),
		);
		assert.ok(lastFrame?.includes("\x1b[2J"));
		await pair.step("scroll the raw image back", (side) => side.fixture.transcript.scrollBy(-1));
		await pair.step("resize", (side) => side.terminal.resize(COLUMNS + 4, ROWS + 2));
		await pair.stop();
	});
});

class MountedBox implements DomComponent {
	readonly box = new ElementBox();

	render(): readonly string[] {
		return [];
	}

	invalidate(): void {}

	[DOM_ELEMENT](): ElementBox {
		return this.box;
	}
}

function pictureElement(): ImageElement {
	const header = Buffer.alloc(24);
	Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(header);
	header.writeUInt32BE(80, 16);
	header.writeUInt32BE(60, 20);
	const picture = new ImageElement();
	picture.src = `data:image/png;base64,${header.toString("base64")}`;
	return picture;
}

describe("TuiDomScreen image elements", () => {
	const cellDimensions = getCellDimensions();
	before(() => {
		setCapabilities(KITTY);
		setCellDimensions({ widthPx: 10, heightPx: 20 });
	});
	after(() => {
		setCellDimensions(cellDimensions);
		resetCapabilitiesCache();
	});

	it("places an image in a bordered popover inside its border", async () => {
		const mounted = new MountedBox();
		const input = new TextBlock("input");
		const popover = new Popover();
		popover.style.borderStyle = "rounded";
		popover.append(pictureElement());
		popover.anchor = input;
		popover.placement = "top-start";
		mounted.box.append(input, popover);
		const tui = new TestTui(20, 6);
		await tui.start();
		tui.host.setLayoutRoot(
			new VStack([
				{ component: new Lines([]), basis: 5, shrink: 0 },
				{ component: mounted, basis: 1, shrink: 0 },
			]),
		);
		await tui.draw();
		popover.show();
		const screen = await tui.draw();
		assert.deepStrictEqual(screen.slice(0, 5), ["╭────────╮", "│        │", "│        │", "│        │", "╰────────╯"]);
		assert.match(tui.writes.at(-1)!, /\x1b\[2;2H\x1b_Ga=T,f=100,q=2,C=1,c=8,r=3,i=\d+;/);
		tui.stop();
	});

	it("leaves out every image under a modal dialog, even outside its box, and places them again when it closes", async () => {
		const mounted = new MountedBox();
		const dialog = new Dialog();
		dialog.append(new TextBlock("ok"));
		mounted.box.append(pictureElement(), new TextBlock("text"), dialog);
		const tui = new TestTui(20, 6);
		await tui.start();
		tui.host.setLayoutRoot(new VStack([{ component: mounted, basis: 6, shrink: 0 }]));
		await tui.draw();
		assert.match(tui.writes.at(-1)!, /\x1b\[1;1H\x1b_Ga=T,f=100,q=2,C=1,c=8,r=3,i=\d+;/);

		dialog.showModal();
		await tui.draw();
		assert.deepStrictEqual(imageCommands(tui.writes.at(-1)!), ["row none, 6 rows erased after: \x1b_Ga=d,d=a,q=2\x1b\\"]);

		dialog.close();
		await tui.draw();
		assert.match(tui.writes.at(-1)!, /\x1b\[1;1H\x1b_Ga=p,q=2,C=1,c=8,r=3,i=\d+\x1b\\/);
		tui.stop();
	});

	it("leaves out an image a popover covers part of, and places it again when the popover closes", async () => {
		const mounted = new MountedBox();
		const input = new TextBlock("input");
		const popover = new Popover();
		popover.append(new TextBlock("menu"));
		popover.anchor = input;
		popover.placement = "top-start";
		mounted.box.append(pictureElement(), input, popover);
		const tui = new TestTui(20, 4);
		await tui.start();
		tui.host.setLayoutRoot(new VStack([{ component: mounted, basis: 4, shrink: 0 }]));
		await tui.draw();
		assert.match(tui.writes.at(-1)!, /\x1b\[1;1H\x1b_Ga=T,f=100,q=2,C=1,c=8,r=3,i=\d+;/);

		popover.show();
		await tui.draw();
		assert.deepStrictEqual(imageCommands(tui.writes.at(-1)!), ["row none, 4 rows erased after: \x1b_Ga=d,d=a,q=2\x1b\\"]);

		popover.close();
		await tui.draw();
		assert.match(tui.writes.at(-1)!, /\x1b\[1;1H\x1b_Ga=p,q=2,C=1,c=8,r=3,i=\d+\x1b\\/);
		tui.stop();
	});

	it("leaves out a legacy image of a dialog that is cut at a side, but not the text under it", async () => {
		setCapabilities(KITTY);
		const mounted = new MountedBox();
		const dialog = new Dialog();
		const sideways = new ElementScrollView();
		const legacy = new AnsiComponentElement(new Lines([...imageLines(0), "0123456789"]));
		dialog.style.width = 8;
		Object.assign(sideways.style, { overflowX: "auto", scrollbarWidth: "none" });
		Object.assign(legacy.style, { width: 8, flexShrink: 0 });
		sideways.append(legacy);
		dialog.append(sideways);
		mounted.box.append(dialog);
		const tui = new TestTui(20, 6);
		await tui.start();
		tui.host.setLayoutRoot(new VStack([{ component: mounted, basis: 6, shrink: 0 }]));
		await tui.draw();
		dialog.showModal();
		const drawn = async () => {
			const screen = await tui.draw();
			const commands = imageCommands(tui.writes.at(-1)!).map((command) => /\x1b_G(a=.)/.exec(command)?.[1]);
			return [screen.findLast((row) => row !== "")?.trim(), ...commands];
		};
		assert.deepStrictEqual(await drawn(), ["01234567", "a=d", "a=T"]);
		legacy.style.width = 10;
		assert.deepStrictEqual(await drawn(), ["01234567", "a=d"], "cut at the right");
		sideways.scrollLeft = 2;
		assert.deepStrictEqual(await drawn(), ["23456789"], "cut at the left");
		tui.stop();
	});

	it("skips a horizontally clipped legacy image when the page scrolls past its first row", async () => {
		setCapabilities(KITTY);
		const mounted = new MountedBox();
		const sideways = new ElementScrollView();
		Object.assign(sideways.style, { overflowX: "auto", scrollbarWidth: "none" });
		const legacy = new AnsiComponentElement(
			new Lines([...imageLines(0), ...Array.from({ length: 12 }, (_, index) => `row ${index}`)]),
		);
		Object.assign(legacy.style, { width: 30, flexShrink: 0 });
		sideways.append(legacy);
		mounted.box.append(sideways);
		const transcript = new ScrollView(mounted, { follow: "end", primary: true, scrollbar: "hidden" });
		const tui = new TestTui(20, 6);
		await tui.start();
		tui.host.setLayoutRoot(new VStack([{ component: transcript, basis: 0, grow: 1, minSize: 1 }]));
		transcript.scrollTo(0);
		await tui.draw();
		sideways.scrollLeft = 4;
		await tui.draw();
		transcript.scrollTo(1);
		const screen = await tui.draw();
		assert.strictEqual(screen[0], "");
		tui.stop();
	});
});
