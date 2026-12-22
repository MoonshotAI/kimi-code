import assert from "node:assert";
import { after, before, describe, it } from "node:test";
import { ScrollView as LegacyScrollView } from "../src/components/scroll-view.ts";
import { VStack } from "../src/components/v-stack.ts";
import { DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { Theme } from "../src/dom/color.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { setTerminalColors } from "../src/dom/document.ts";
import { Box, ScrollView } from "../src/dom/element.ts";
import { Popover } from "../src/dom/popover.ts";
import { TextBlock } from "../src/dom/text.ts";
import { Input, TextArea } from "../src/dom/text-control.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import { type Component, CURSOR_MARKER, type TuiMouseEvent, type TuiMouseEventResult } from "../src/tui.ts";
import { TestTui } from "./test-tui.ts";

class Lines implements Component {
	readonly mouse: string[] = [];
	lines: readonly string[];

	constructor(...lines: string[]) {
		this.lines = lines;
	}

	render(): readonly string[] {
		return this.lines;
	}

	invalidate(): void {}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult {
		this.mouse.push(`${event.type} ${event.x},${event.y}`);
		return { handled: true };
	}
}

class Keys implements Component {
	readonly keys: string[] = [];

	render(): readonly string[] {
		return ["keys"];
	}

	invalidate(): void {}

	handleInput(data: string): void {
		this.keys.push(data);
	}
}

class Mounted implements DomComponent {
	readonly box = new Box();

	render(): readonly string[] {
		return [];
	}

	invalidate(): void {}

	[DOM_ELEMENT](): Box {
		return this.box;
	}
}

function press(tui: TestTui, x: number, y: number): void {
	tui.terminal.sendInput(`\x1b[<0;${x + 1};${y + 1}M`);
}

function release(tui: TestTui, x: number, y: number): void {
	tui.terminal.sendInput(`\x1b[<0;${x + 1};${y + 1}m`);
}

async function setUp() {
	const legacy = new Lines("legacy 0", "legacy 1", `legacy${CURSOR_MARKER} 2`);
	const mounted = new Mounted();
	const input = new TextBlock("input");
	const popover = new Popover();
	popover.append(new TextBlock("menu"));
	popover.anchor = input;
	popover.placement = "top-start";
	mounted.box.append(input, popover);
	const tui = new TestTui(12, 4);
	await tui.start();
	tui.host.setLayoutRoot(
		new VStack([
			{ component: legacy, basis: 3, shrink: 0 },
			{ component: mounted, basis: 1, shrink: 0 },
		]),
	);
	return { tui, legacy, popover };
}

describe("TuiDomScreen top layer", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("paints popovers over the overlays", async () => {
		const { tui, popover } = await setUp();
		tui.host.showOverlay(new Lines("overlay!"), { row: 2, col: 0, nonCapturing: true });
		assert.deepStrictEqual(await tui.draw(), ["legacy 0", "legacy 1", "overlay!", "input"]);

		popover.show();
		assert.deepStrictEqual(await tui.draw(), ["legacy 0", "legacy 1", "menulay!", "input"]);
		tui.stop();
	});

	it("moves the cursor to where the components put it, unless a popover covers it", async () => {
		const { tui, popover } = await setUp();
		const lastFrame = (): string => tui.writes.findLast((write) => write.includes("\x1b[?2026l")) ?? "";
		await tui.draw();
		assert.match(lastFrame(), /\x1b\[3;7H/);

		popover.replaceChildren(new TextBlock("menu1234"));
		popover.show();
		assert.deepStrictEqual(await tui.draw(), ["legacy 0", "legacy 1", "menu1234", "input"]);
		assert.doesNotMatch(lastFrame(), /\x1b\[3;7H/);
		tui.stop();
	});

	it("hides the cursor under a modal dialog and keeps every pointer event from the components", async () => {
		const { tui, legacy } = await setUp();
		const lastFrame = (): string => tui.writes.findLast((write) => write.includes("\x1b[?2026l")) ?? "";
		const dialog = new Dialog();
		dialog.append(new TextBlock("ok"));
		tui.host.document.root.append(dialog);
		dialog.showModal();
		assert.deepStrictEqual(await tui.draw(), ["legacy 0", "legacok1", "legacy 2", "input"]);
		assert.doesNotMatch(lastFrame(), /\x1b\[3;7H/);

		press(tui, 6, 2);
		release(tui, 6, 2);
		tui.terminal.sendInput("\x1b[<65;7;3M");
		assert.deepStrictEqual(legacy.mouse, []);
		dialog.close();
		await tui.draw();
		assert.match(lastFrame(), /\x1b\[3;7H/);
		tui.stop();
	});

	it("suppresses Ctrl+F while a modal dialog is open, and restores focus across modal dialog -> search -> main input on Escape", async () => {
		const tui = new TestTui(40, 12);
		const input = new Keys();
		tui.host.addChild(input);
		tui.host.setFocus(input);
		await tui.start();
		await tui.draw();

		tui.terminal.sendInput("\x06");
		await tui.flush();
		assert.ok((await tui.draw()).some((row) => row.includes("Find in transcript")));

		const popover = new Popover();
		popover.append(new TextBlock("menu"));
		const dialog = new Dialog();
		dialog.append(new TextBlock("ok"));
		tui.document.root.append(popover, dialog);
		popover.show();
		dialog.showModal();
		await tui.draw();

		const dialogKeys: string[] = [];
		dialog.addEventListener("keydown", (event) => {
			dialogKeys.push(`${event.ctrlKey ? "ctrl+" : ""}${event.key}`);
		});
		tui.terminal.sendInput("\x06");
		await tui.flush();
		assert.strictEqual(dialog.open, true);
		assert.deepStrictEqual(dialogKeys, ["ctrl+f"]);

		tui.terminal.sendInput("\x1b");
		await tui.flush();
		assert.strictEqual(dialog.open, false);
		assert.strictEqual(popover.open, true);
		assert.ok(tui.document.activeElement instanceof Input);

		tui.terminal.sendInput("x");
		await tui.flush();
		assert.ok((await tui.draw()).some((row) => row.includes("│ x")));

		tui.terminal.sendInput("\x1b");
		await tui.flush();
		assert.ok(!(await tui.draw()).some((row) => row.includes("Find in transcript")));

		tui.terminal.sendInput("a");
		await tui.flush();
		assert.deepStrictEqual(input.keys, ["a"]);
		tui.stop();
	});

	it("runs the built-in Escape chain and decodes split bracketed paste with tmux CSI-u newlines into focused TextArea", async () => {
		const tui = new TestTui(40, 12);
		const mounted = new Mounted();
		const transcript = new TextBlock("selectable line");
		const editor = new TextArea();
		mounted.box.append(transcript, editor);
		await tui.start();
		tui.host.setLayoutRoot(mounted);
		await tui.draw();

		const dialog = new Dialog();
		const area = new TextArea();
		area.autoFocus = true;
		dialog.append(new TextBlock("dialog body"), area);
		tui.document.root.append(dialog);
		dialog.showModal();
		await tui.draw();
		assert.strictEqual(tui.document.activeElement, area);

		tui.terminal.sendInput("\x1b[200~alpha\x1b[13u");
		tui.terminal.sendInput("beta\x1b[27;1;13~gamma\x1b[201~");
		await tui.flush();
		assert.strictEqual(area.value, "alpha\nbeta\ngamma");

		area.setSelectionRange(0, 5);
		assert.strictEqual(area.selectionStart, 0);
		assert.strictEqual(area.selectionEnd, 5);

		const topPopover = new Popover();
		topPopover.closeOnEscape = true;
		topPopover.append(new TextBlock("tip"));
		tui.document.root.append(topPopover);
		topPopover.show();
		await tui.draw();

		// 1st Escape collapses the focused TextArea's non-empty selection while keeping popover and dialog open.
		tui.terminal.sendInput("\x1b");
		await tui.flush();
		assert.strictEqual(area.selectionStart, 5);
		assert.strictEqual(area.selectionEnd, 5);
		assert.strictEqual(topPopover.open, true);
		assert.strictEqual(dialog.open, true);

		// 2nd Escape closes the closeOnEscape popover shown above the modal dialog.
		tui.terminal.sendInput("\x1b");
		await tui.flush();
		assert.strictEqual(topPopover.open, false);
		assert.strictEqual(dialog.open, true);

		// 3rd Escape closes the modal dialog itself.
		tui.terminal.sendInput("\x1b");
		await tui.flush();
		assert.strictEqual(dialog.open, false);
		tui.stop();
	});

	it("gives the document the pointer events over the top layer, and the components the others", async () => {
		const { tui, legacy, popover } = await setUp();
		popover.closeOnOutsideClick = true;
		await tui.draw();
		popover.show();
		await tui.draw();
		const events: string[] = [];
		popover.addEventListener("click", (event) => events.push(`click ${event.x},${event.y}`));

		press(tui, 1, 2);
		release(tui, 1, 2);
		assert.deepStrictEqual(events, ["click 1,2"]);
		assert.deepStrictEqual(legacy.mouse, []);

		press(tui, 6, 2);
		release(tui, 6, 2);
		assert.strictEqual(popover.open, false);
		assert.deepStrictEqual(legacy.mouse, ["press 6,2", "release 6,2", "click 6,2"]);
		assert.deepStrictEqual(await tui.draw(), ["legacy 0", "legacy 1", "legacy 2", "input"]);
		tui.stop();
	});

	it("drops a sideways wheel report instead of taking it for a press that stops the wheel", async () => {
		const { tui, popover } = await setUp();
		const view = new ScrollView();
		Object.assign(view.style, { flexGrow: 1, flexBasis: 0 });
		view.append(...Array.from({ length: 9 }, (_, index) => new TextBlock(`item${index}`)));
		popover.replaceChildren(view);
		popover.style.height = 3;
		tui.host.setWheelScrollLines(1);
		await tui.draw();
		popover.show();
		await tui.draw();
		const pressed: string[] = [];
		popover.addEventListener("pointerdown", (event) => pressed.push(event.button));

		for (const button of [65, 66, 67, 65]) tui.terminal.sendInput(`\x1b[<${button};2;2M`);
		assert.deepStrictEqual(pressed, []);
		assert.strictEqual(view.scrollTop, 2);
		tui.stop();
	});

	it("forwards trailing keystrokes in a batched chunk to the restored legacy component after Escape closes a DOM modal", async () => {
		const tui = new TestTui(30, 8);
		await tui.start();
		const keys = new Keys();
		const host = new Mounted();
		const dialog = new Dialog();
		dialog.append(new TextBlock("Modal"));
		host.box.append(dialog);
		tui.host.setLayoutRoot(
			new VStack([
				{ component: keys, basis: 1, shrink: 0 },
				{ component: host, basis: 1, shrink: 0 },
			]),
		);
		tui.host.setFocus(keys);
		await tui.draw();

		dialog.showModal();
		await tui.draw();
		assert.strictEqual(dialog.open, true);

		tui.terminal.sendInput("\x1b[27uhi");
		await tui.draw();
		assert.strictEqual(dialog.open, false);
		assert.deepStrictEqual(keys.keys, ["h", "i"]);

		dialog.showModal();
		await tui.draw();
		tui.host.openSearch("Modal");
		await tui.draw();
		assert.strictEqual(tui.screen().some((line) => line.includes("Find in")), false);
		dialog.close();

		const inlineInput = new Input();
		host.box.append(inlineInput);
		await tui.draw();
		inlineInput.focus();
		assert.strictEqual(tui.document.activeElement, inlineInput);
		tui.host.setFocus(null);
		assert.strictEqual(tui.document.activeElement, null);
		tui.stop();
	});

	it("routes focused search component handleInput paste into the native search Input", async () => {
		const tui = new TestTui(48, 12);
		const mounted = new Mounted();
		mounted.box.append(new TextBlock("alpha beta! gamma"));
		tui.host.addChild(mounted);
		await tui.start();
		await tui.draw();

		tui.host.openSearch();
		await tui.draw();
		const focused = tui.host.getFocusedComponent();
		assert.ok(focused?.handleInput);
		focused.handleInput("\x1b[200~beta\x1b[201~");
		await tui.flush();
		assert.ok(tui.document.activeElement instanceof Input);
		assert.strictEqual(tui.document.activeElement.value, "beta");
		assert.ok((await tui.draw()).some((row) => row.includes("│ beta")));

		tui.terminal.sendInput("!");
		await tui.flush();
		assert.strictEqual(tui.document.activeElement.value, "beta!");
		assert.ok((await tui.draw()).some((row) => row.includes("│ beta!")));
		tui.stop();
	});

	it("defers PageUp to a focused TextArea inside a Popover while keeping main-tree transcript PageUp scrolling", async () => {
		const tui = new TestTui(40, 8);
		const transcript = new LegacyScrollView(
			new Lines(...Array.from({ length: 24 }, (_, i) => `transcript ${i}`)),
			{ primary: true, follow: "end" },
		);
		const mounted = new Mounted();
		const mainArea = new TextArea();
		mainArea.style.height = 3;
		mainArea.value = Array.from({ length: 12 }, (_, i) => `draft ${i}`).join("\n");
		mounted.box.append(mainArea);
		tui.host.setLayoutRoot(
			new VStack([
				{ component: transcript, basis: 0, grow: 1, shrink: 1 },
				{ component: mounted, basis: 3, shrink: 0 },
			]),
		);
		await tui.start();
		await tui.draw();

		mainArea.focus();
		const endOffset = mainArea.value.length;
		mainArea.setSelectionRange(endOffset, endOffset);
		await tui.draw();
		const initialTop = tui.host.viewportTop;
		assert.ok(initialTop > 0);
		tui.terminal.sendInput("\x1b[5~");
		await tui.draw();
		assert.ok(tui.host.viewportTop < initialTop);
		assert.strictEqual(mainArea.selectionStart, endOffset);

		const pop = new Popover();
		const popArea = new TextArea();
		popArea.style.width = 20;
		popArea.style.height = 3;
		popArea.autoFocus = true;
		popArea.value = Array.from({ length: 12 }, (_, i) => `pop ${i}`).join("\n");
		pop.append(popArea);
		tui.document.root.append(pop);
		pop.show();
		await tui.draw();
		const popEnd = popArea.value.length;
		popArea.setSelectionRange(popEnd, popEnd);
		const beforeTop = tui.host.viewportTop;
		tui.terminal.sendInput("\x1b[5~");
		await tui.flush();
		await tui.draw();
		assert.strictEqual(tui.host.viewportTop, beforeTop);
		assert.ok(popArea.selectionStart < popEnd);
		tui.stop();
	});

	it("keeps top-layer flashes above modal dialog backdrops and keeps Jump to bottom inert below modal dialogs and popovers", async () => {
		const tui = new TestTui(30, 8, { scrollToEndIndicator: () => "\x1b[38;2;0;120;255m ↓ Jump \x1b[39m" });
		const view = new ScrollView();
		view.stickToBottom = true;
		Object.assign(view.style, { flexBasis: 0, flexGrow: 1, scrollbarWidth: "none" });
		for (let i = 0; i < 20; i++) view.append(new TextBlock(`row ${i}`));
		tui.document.scrollingElement = view;
		const mounted = new Mounted();
		mounted.box.style.flexGrow = 1;
		mounted.box.append(view);
		tui.host.setLayoutRoot(mounted);
		await tui.start();
		tui.document.theme = new Theme({ text: { kind: "rgb", r: 240, g: 240, b: 240 } });
		setTerminalColors(tui.document, { background: { r: 20, g: 20, b: 20 }, foreground: { r: 240, g: 240, b: 240 } });
		await tui.draw();

		view.scrollTop = 5;
		await tui.draw();
		const jumpCol = tui.screen()[7]!.indexOf("↓");
		assert.ok(jumpCol > 0);
		const restBg = tui.cell(jumpCol, 7).bg;

		// Hovering Jump to bottom applies the S1 hover tint when a document theme is present.
		tui.terminal.sendInput(`\x1b[<35;${jumpCol + 1};8M`);
		await tui.draw();
		const hoveredBg = tui.cell(jumpCol, 7).bg;
		assert.notStrictEqual(hoveredBg, restBg);

		// Opening a modal dialog dims Jump to bottom under its backdrop and blocks clicks on Jump to bottom.
		const dialog = new Dialog();
		dialog.closeOnOutsideClick = true;
		Object.assign(dialog.style, { width: 12, height: 3, borderStyle: "rounded" });
		dialog.append(new TextBlock("Modal"));
		tui.document.root.append(dialog);
		dialog.showModal();
		tui.host.flash("Copied!", 60_000);
		await tui.draw();

		// Flash stays bright and inverse at row 0 top-right above the modal backdrop.
		assert.ok(tui.screen()[0]!.endsWith("Copied!"));
		assert.strictEqual(tui.cell(28, 0).inverse, true);

		// Clicking directly through the active flash pill on row 0 still hits the modal backdrop underneath.
		press(tui, 28, 0);
		release(tui, 28, 0);
		await tui.draw();
		assert.strictEqual(dialog.open, false);

		// Re-open the modal dialog and verify clicking over Jump to bottom on row 7 hits the modal backdrop instead of jumping.
		dialog.showModal();
		await tui.draw();
		press(tui, jumpCol, 7);
		release(tui, jumpCol, 7);
		await tui.draw();
		assert.strictEqual(dialog.open, false);
		assert.strictEqual(view.scrollTop, 5);

		// Re-open the modal dialog and verify Escape still closes the dialog while the flash remains on top.
		dialog.showModal();
		await tui.draw();
		assert.strictEqual(dialog.open, true);
		tui.terminal.sendInput("\x1b");
		await tui.draw();
		assert.strictEqual(dialog.open, false);
		assert.ok(tui.screen()[0]!.endsWith("Copied!"));
		tui.stop();
	});

	it("keeps flash pinned at screen row 0 and passes clicks through when a tall legacy overlay shifts contentOffset", async () => {
		const tui = new TestTui(30, 8, { scrollToEndIndicator: () => " ↓ Jump " });
		let clicked = 0;
		const topRight = new TextBlock("BTN");
		topRight.addEventListener("click", () => {
			clicked++;
		});
		const bar = new Box();
		bar.style.flexDirection = "row";
		const fill = new Box();
		Object.assign(fill.style, { flexBasis: 0, flexGrow: 1 });
		bar.append(fill, topRight);
		const view = new ScrollView();
		view.stickToBottom = true;
		Object.assign(view.style, { flexBasis: 0, flexGrow: 1, scrollbarWidth: "none" });
		for (let i = 0; i < 20; i++) view.append(new TextBlock(`row ${i}`));
		tui.document.scrollingElement = view;
		const mounted = new Mounted();
		mounted.box.style.flexGrow = 1;
		mounted.box.append(bar, view);
		tui.host.setLayoutRoot(mounted);
		await tui.start();
		view.scrollTop = 4;
		const tallOverlay = tui.host.showOverlay(
			{
				invalidate: () => {},
				render: () => Array.from({ length: 12 }, (_, idx) => `ov-${idx}`),
			},
			{ nonCapturing: true, anchor: "top-left", width: 8 },
		);
		tui.host.flash("Toast!", 60_000);
		await tui.draw();

		// Despite contentOffset = 4, ScreenRowPopover keeps the flash pinned to screen row 0 top-right.
		assert.ok(tui.screen()[0]!.endsWith("Toast!"));
		tallOverlay.hide();
		await tui.draw();
		assert.ok(tui.screen()[0]!.endsWith("Toast!"));
		press(tui, 28, 0);
		release(tui, 28, 0);
		await tui.draw();
		assert.strictEqual(clicked, 1);
		tui.stop();
	});
});
