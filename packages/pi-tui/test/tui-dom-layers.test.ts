import assert from "node:assert";
import { after, before, describe, it } from "node:test";
import { rgbColor } from "../src/colors.ts";
import { ScrollView } from "../src/components/scroll-view.ts";
import { DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { Theme } from "../src/dom/color.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { setTerminalColors } from "../src/dom/document.ts";
import { Box, type Element } from "../src/dom/element.ts";
import { Image } from "../src/dom/image.ts";
import { Popover } from "../src/dom/popover.ts";
import { TextBlock } from "../src/dom/text.ts";
import {
	getCellDimensions,
	resetCapabilitiesCache,
	setCapabilities,
	setCellDimensions,
	type TerminalCapabilities,
} from "../src/terminal-image.ts";
import type { Component, OverlayOptions, TuiMouseEventResult } from "../src/tui.ts";
import { TestTui } from "./test-tui.ts";

const COLUMNS = 24;
const ROWS = 6;
const LABEL = "[end]";
const TEXT: TerminalCapabilities = { images: null, trueColor: true, hyperlinks: true };
const KITTY: TerminalCapabilities = { ...TEXT, images: "kitty" };

const sgr = (button: number, x: number, y: number, end = "M") => `\x1b[<${button};${x + 1};${y + 1}${end}`;
const move = (x: number, y: number) => sgr(35, x, y);
const press = (x: number, y: number) => sgr(0, x, y);
const drag = (x: number, y: number) => sgr(32, x, y);
const release = (x: number, y: number) => sgr(0, x, y, "m");
const wheelUp = (x: number, y: number) => sgr(64, x, y);
const wheelDown = (x: number, y: number) => sgr(65, x, y);

function lines(count: number): TextBlock[] {
	return Array.from({ length: count }, (_, index) => new TextBlock(`line ${index}`));
}

function picture(): Image {
	const header = Buffer.alloc(24);
	Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(header);
	header.writeUInt32BE(80, 16);
	header.writeUInt32BE(60, 20);
	const image = new Image();
	image.src = `data:image/png;base64,${header.toString("base64")}`;
	return image;
}

/** A transcript that follows its end, in a dark terminal with a theme, on a screen with a label to jump to the end. */
class Transcript {
	readonly tui: TestTui;
	readonly content = new Box();
	readonly view: ScrollView;

	constructor(children: readonly Element[] = lines(20), columns = COLUMNS) {
		this.tui = new TestTui(columns, ROWS, { scrollToEndIndicator: () => LABEL, wheelScrollLines: 1 });
		this.content.append(...children);
		const mounted: DomComponent = { [DOM_ELEMENT]: () => this.content, render: () => [], invalidate: () => {} };
		this.view = new ScrollView(mounted, { primary: true, follow: "end", scrollbar: "hidden" });
	}

	async start(): Promise<void> {
		this.tui.host.setLayoutRoot(this.view);
		await this.tui.start();
		setTerminalColors(this.tui.document, { background: { r: 0, g: 0, b: 0 } });
		this.tui.document.theme = new Theme({ text: rgbColor(200, 200, 200) });
		await this.tui.draw();
	}

	async input(...sequences: string[]): Promise<string[]> {
		for (const sequence of sequences) this.tui.terminal.sendInput(sequence);
		return this.tui.draw();
	}

	/** Scrolls up by a row, and gives the cell the label starts at. */
	async showLabel(): Promise<[x: number, y: number]> {
		this.view.scrollBy(-1);
		await this.tui.draw();
		const y = ROWS - 1;
		const x = this.tui.screen()[y]!.indexOf(LABEL);
		assert.ok(x >= 0, "the label is on the last row");
		return [x, y];
	}

	background(x: number, y: number): string {
		return this.tui.cell(x, y).bg.toString(16);
	}

	overlay(rows: readonly string[], options: OverlayOptions, result?: TuiMouseEventResult): string[] {
		const mouse: string[] = [];
		const component: Component = {
			render: () => rows,
			invalidate: () => {},
			handleMouse: (event) => {
				mouse.push(`${event.type} ${event.x},${event.y}`);
				return result;
			},
		};
		this.tui.host.showOverlay(component, { nonCapturing: true, ...options });
		return mouse;
	}
}

const IDLE = (-1).toString(16);
const [HOVERED, PRESSED] = ["101010", "1c1c1c"];

describe("TuiDomScreen layers over the page", () => {
	const cellDimensions = getCellDimensions();
	before(() => {
		setCapabilities(TEXT);
		setCellDimensions({ widthPx: 10, heightPx: 20 });
	});
	after(() => {
		setCellDimensions(cellDimensions);
		resetCapabilitiesCache();
	});

	it("lights the jump-to-end label up under the pointer, more while it is pressed, and jumps on the click", async () => {
		const page = new Transcript();
		await page.start();
		const [x, y] = await page.showLabel();
		const look = () => [page.background(x - 1, y), page.background(x, y), page.background(x + LABEL.length - 1, y)];
		assert.deepStrictEqual(look(), [IDLE, IDLE, IDLE]);
		await page.input(move(x, y));
		assert.deepStrictEqual(look(), [IDLE, HOVERED, HOVERED]);
		await page.input(press(x, y));
		assert.deepStrictEqual(look(), [IDLE, PRESSED, PRESSED]);
		assert.strictEqual(page.view.isFollowingEnd, false);
		await page.input(release(x, y));
		assert.strictEqual(page.view.isFollowingEnd, true);
		assert.strictEqual(page.tui.screen()[y], "line 19");

		// It comes back as the pointer finds it: still there and no longer pressed, or gone.
		await page.showLabel();
		await page.tui.draw();
		assert.deepStrictEqual(look(), [IDLE, HOVERED, HOVERED]);
		page.view.scrollToEnd();
		await page.input(move(0, 0));
		await page.showLabel();
		assert.deepStrictEqual(look(), [IDLE, IDLE, IDLE]);
		page.tui.stop();
	});

	it("does not jump when the press ends beside the label, or when a listener cancelled the press or the click", async () => {
		const page = new Transcript();
		await page.start();
		const [x, y] = await page.showLabel();
		await page.input(press(x, y), drag(x, y - 2));
		assert.strictEqual(page.background(x, y), IDLE);
		await page.input(release(x, y - 2));
		assert.strictEqual(page.view.isFollowingEnd, false);
		assert.strictEqual(page.tui.host.hasActiveSelection(), false);

		for (const type of ["pointerdown", "click"] as const) {
			const cancel = (event: { preventDefault(): void }) => event.preventDefault();
			page.tui.document.root.addEventListener(type, cancel);
			await page.input(press(x, y), release(x, y));
			assert.strictEqual(page.view.isFollowingEnd, false, type);
			page.tui.document.root.removeEventListener(type, cancel);
		}
		await page.input(press(x, y), release(x, y));
		assert.strictEqual(page.view.isFollowingEnd, true);
		page.tui.stop();
	});

	it("keeps the label out of the children of its view, whose event a click on it is", async () => {
		const page = new Transcript();
		await page.start();
		const [x, y] = await page.showLabel();
		const { root, scrollingElement } = page.tui.document;
		assert.ok(scrollingElement);
		const events: string[] = [];
		const nameOf = (target: unknown) => (target === root ? "root" : target === scrollingElement ? "view" : "other");
		for (const type of ["pointerenter", "click"] as const) {
			root.addEventListener(type, (event) => events.push(`${event.type} ${nameOf(event.target)}`), { capture: true });
		}
		await page.input(move(x, y));
		assert.deepStrictEqual(events.splice(0), ["pointerenter root", "pointerenter view"]);
		page.tui.terminal.sendInput(press(x, y));
		page.tui.terminal.sendInput(release(x, y));
		assert.deepStrictEqual(events, ["click view"]);
		assert.deepStrictEqual(scrollingElement.children, [page.content]);
		assert.strictEqual(root.children.length, 1);
		page.tui.stop();
	});

	it("draws one frame when the label shows, and none after it", async () => {
		const page = new Transcript();
		await page.start();
		await page.tui.flush();
		const frames = page.tui.writes.length;
		await page.showLabel();
		await page.tui.flush();
		assert.strictEqual(page.tui.writes.length, frames + 1);
		page.tui.stop();
	});

	it("draws one frame when the label under the pointer goes", async () => {
		const page = new Transcript();
		await page.start();
		for (const [before, last] of [
			[move, wheelDown],
			[press, release],
		] as const) {
			const [x, y] = await page.showLabel();
			await page.input(before(x, y));
			await page.tui.flush();
			const frames = page.tui.writes.length;
			page.tui.terminal.sendInput(last(x, y));
			await page.tui.flush();
			await page.tui.flush();
			assert.strictEqual(page.view.isFollowingEnd, true);
			assert.strictEqual(page.tui.writes.length, frames + 1);
		}
		page.tui.stop();
	});

	it("clicks nothing when the label went while it was pressed, even if there is one again", async () => {
		const page = new Transcript();
		await page.start();
		const clicks: string[] = [];
		page.tui.document.root.addEventListener("click", (event) => clicks.push(`${event.x},${event.y}`));
		for (const again of [false, true]) {
			const [x, y] = await page.showLabel();
			await page.input(press(x, y), wheelDown(x, y));
			assert.strictEqual(page.view.isFollowingEnd, true);
			if (again) await page.showLabel();
			await page.input(release(x, y));
			assert.deepStrictEqual([clicks, page.view.isFollowingEnd], [[], !again]);
		}
		page.tui.stop();
	});

	it("shows the label pressed when no move came before the press", async () => {
		const page = new Transcript();
		await page.start();
		const [x, y] = await page.showLabel();
		await page.input(press(x, y));
		assert.strictEqual(page.background(x, y), PRESSED);
		page.tui.stop();
	});

	it("puts the label in the middle of the last row of its view after a resize, and cuts it in a narrow one", async () => {
		const page = new Transcript();
		await page.start();
		await page.showLabel();
		await page.tui.resize(11, 4);
		assert.strictEqual((await page.tui.draw())[3], `lin${LABEL}`);
		await page.tui.resize(3, 4);
		assert.strictEqual((await page.tui.draw())[3], LABEL.slice(0, 3));
		page.tui.stop();
	});

	it("draws an image under the label and a flash message, and not one an overlay covers a part of", async () => {
		setCapabilities(KITTY);
		try {
			// The images are 8 columns wide and 3 rows high, at rows 1 and 6 of the page, and the label starts at column 5.
			const page = new Transcript([...lines(1), picture(), ...lines(2), picture(), ...lines(1)], 16);
			await page.start();
			const drawn = async (scrollTop: number) => {
				page.view.scrollTo(scrollTop);
				await page.tui.draw();
				const images = page.tui.writes.at(-1)!.matchAll(/\x1b\[(\d+);1H\x1b_Ga=[pT],/g);
				return [...images].map((match) => Number(match[1]) - 1);
			};
			assert.deepStrictEqual(await drawn(3), [0, 3]);
			assert.strictEqual(page.tui.screen()[ROWS - 1]!.trim(), LABEL, "the label is on the last row of the second image");
			assert.deepStrictEqual(await drawn(1), [0, 5]);
			assert.strictEqual(page.tui.screen()[ROWS - 1]!.trim(), LABEL, "the label is on the first row of the second image");

			page.tui.host.flash("x".repeat(12), 60_000);
			assert.deepStrictEqual(await drawn(3), [0, 3], "the message is on the last row of the first image");

			page.overlay(["over"], { row: 0, col: 7, width: 4 });
			assert.deepStrictEqual(await drawn(3), [3], "the overlay covers a column of the first image");
			page.tui.host.hideOverlay();
			assert.deepStrictEqual(await drawn(3), [0, 3]);
			page.tui.stop();
		} finally {
			setCapabilities(TEXT);
		}
	});

	it("shows a flash message over a dialog opened after it, in the first rows of the screen, and leaves the pointer to what is under it", async () => {
		const page = new Transcript();
		await page.start();
		page.tui.host.flash("first", 60_000);
		page.tui.host.flash("saved", 60_000);
		const dialog = new Dialog();
		const button = new TextBlock("b".repeat(COLUMNS - 4));
		dialog.style.height = ROWS - 2;
		dialog.append(button);
		page.tui.document.root.append(dialog);
		dialog.showModal();
		const screen = await page.tui.draw();
		assert.ok(screen[0]!.endsWith(" first"));
		assert.strictEqual(screen[1]!.slice(2), `${"b".repeat(COLUMNS - 9)} saved`);
		assert.strictEqual(page.tui.cell(COLUMNS - 5, 1).inverse, true);

		const events: string[] = [];
		for (const type of ["pointerenter", "click"] as const) {
			button.addEventListener(type, (event) => events.push(`${event.type} ${event.x},${event.y}`));
		}
		const cell = [COLUMNS - 5, 1] as const;
		await page.input(move(...cell), press(...cell), release(...cell));
		assert.deepStrictEqual(events, [`pointerenter ${cell.join()}`, `click ${cell.join()}`]);
		page.tui.stop();
	});

	it("keeps the label and an overlay under a popover and a modal dialog, and out of reach of the pointer there", async () => {
		const page = new Transcript();
		await page.start();
		const [x, y] = await page.showLabel();
		const mouse = page.overlay(["PANEL"], { row: 0, col: 0, width: 5 }, { handled: true });
		const popover = new Popover();
		popover.append(new TextBlock("popover"));
		Object.assign(popover.style, { top: 0, left: 2 });
		page.tui.document.root.append(popover);
		popover.show();
		assert.strictEqual((await page.tui.draw())[0], "PApopover");
		await page.input(move(3, 0), move(1, 0));
		assert.deepStrictEqual(mouse, ["move 1,0"]);

		const dialog = new Dialog();
		dialog.append(new TextBlock("dialog"));
		page.tui.document.root.append(dialog);
		dialog.showModal();
		await page.tui.draw();
		await page.input(move(1, 0), wheelUp(1, 0), press(x, y), release(x, y));
		assert.deepStrictEqual(mouse, ["move 1,0"]);
		assert.deepStrictEqual([page.view.isFollowingEnd, page.background(x, y)], [false, IDLE]);
		page.tui.stop();
	});

	it("scrolls what is under an overlay that does not take the wheel", async () => {
		const page = new Transcript();
		await page.start();
		const mouse = page.overlay(["latency"], { anchor: "top-right", width: 7 });
		await page.tui.draw();
		const top = page.view.scrollTop;
		assert.strictEqual((await page.input(wheelUp(COLUMNS - 2, 0)))[0], `line ${top - 1}`.padEnd(COLUMNS - 7) + "latency");
		assert.deepStrictEqual(mouse, ["wheel 5,0"]);
		page.tui.stop();
	});

	it("shows flash messages in the rows of the screen and the label in those of the page while an overlay pushes the page up", async () => {
		const page = new Transcript();
		await page.start();
		await page.showLabel();
		page.overlay(Array.from({ length: ROWS + 2 }, (_, index) => `o${index}`), { row: 0, col: COLUMNS - 2, width: 2 });
		page.tui.host.flash("saved", 60_000);
		const screen = await page.tui.draw();
		const top = page.view.scrollTop;
		assert.strictEqual(screen[0], `line ${top + 2}`.padEnd(COLUMNS - 7) + " saved");
		assert.strictEqual(screen[ROWS - 3]!.indexOf(LABEL), Math.floor((COLUMNS - LABEL.length) / 2));
		page.tui.stop();
	});
});
