import assert from "node:assert";
import { describe, it } from "node:test";
import { ScrollView as LegacyScrollView } from "../src/components/scroll-view.ts";
import { Text } from "../src/components/text.ts";
import { VStack } from "../src/components/v-stack.ts";
import { AnsiComponentElement, DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { Box, ScrollView } from "../src/dom/element.ts";
import { SplitPane } from "../src/dom/split-pane.ts";
import { TextBlock } from "../src/dom/text.ts";
import { TextArea } from "../src/dom/text-control.ts";
import type { Component, Focusable } from "../src/tui.ts";
import { TuiDomScreen } from "../src/tui-dom-screen.ts";
import { RecordingTerminal } from "./test-tui.ts";

const sgrWheelUp = (x: number, y: number) => `\x1b[<64;${x + 1};${y + 1}M`;
const sgrWheelDown = (x: number, y: number) => `\x1b[<65;${x + 1};${y + 1}M`;

class FocusableDomComposer implements DomComponent, Focusable {
	focused = false;
	readonly box = new Box();
	readonly textArea = new TextArea();

	constructor() {
		Object.assign(this.box.style, {
			borderStyle: "rounded",
			paddingLeft: 1,
			paddingRight: 1,
			flexShrink: 0,
		});
		this.textArea.autoFocus = true;
		Object.assign(this.textArea.style, { minHeight: 1, maxHeight: 3 });
		this.box.append(this.textArea);
	}

	[DOM_ELEMENT](): Box {
		return this.box;
	}

	render(): string[] {
		return [];
	}

	invalidate(): void {}
}

function mountedShell(root: Box): DomComponent {
	return {
		[DOM_ELEMENT]: () => root,
		render: () => [],
		invalidate: () => {},
	};
}

function buildMainStack() {
	const lines = Array.from(
		{ length: 24 },
		(_, i) => `main row ${String(i + 1).padStart(2, "0")} ${i === 4 ? "TARGET_TOKEN" : "alpha beta"}`,
	).join("\n");
	const legacyScroll = new LegacyScrollView(new Text(lines, 0, 0), {
		follow: "end",
		primary: true,
		scrollbar: "always",
	});
	const composer = new FocusableDomComposer();
	const stack = new VStack([
		{ component: legacyScroll, basis: 0, grow: 1, shrink: 1, minSize: 1 },
		{ component: composer, basis: "auto", grow: 0, shrink: 1, minSize: 3 },
	]);
	return { stack, legacyScroll, composer };
}

function snapshotCells(terminal: RecordingTerminal, cols: number, rows: number) {
	const cells: string[] = [];
	for (let y = 0; y < rows; y++) {
		for (let x = 0; x < cols; x++) {
			const cell = terminal.getCell(x, y);
			cells.push(`${cell.chars}|${cell.fgMode}:${cell.fg}|${cell.bgMode}:${cell.bg}|${cell.bold ? 1 : 0}${cell.inverse ? 1 : 0}${cell.underline ? 1 : 0}`);
		}
	}
	return cells;
}

describe("LegacyComponentBridge AnsiComponentElement container slot projection", () => {
	it("matches bare VStack cell-for-cell when SplitPane trailing is hidden", async () => {
		const cols = 60;
		const rows = 14;

		const bareTerm = new RecordingTerminal(cols, rows, { matchVisibleWidth: true });
		const bareScreen = new TuiDomScreen(bareTerm, { scrollToEndIndicator: () => "↓ Jump to bottom" });
		const bare = buildMainStack();
		bareScreen.setLayoutRoot(bare.stack);
		bareScreen.setFocus(bare.composer);
		bareScreen.start();
		bare.composer.textArea.value = "hello 世界";
		bareScreen.requestRender();
		await bareTerm.waitForRender();

		const slotTerm = new RecordingTerminal(cols, rows, { matchVisibleWidth: true });
		const slotScreen = new TuiDomScreen(slotTerm, { scrollToEndIndicator: () => "↓ Jump to bottom" });
		const slotted = buildMainStack();
		const split = new SplitPane();
		split.sizedPane = "trailing";
		split.paneSize = 24;
		Object.assign(split.style, { flexBasis: 0, flexGrow: 1, flexShrink: 1 });
		const mainSlot = new AnsiComponentElement(slotted.stack);
		Object.assign(mainSlot.style, { flexBasis: 0, flexGrow: 1, flexShrink: 1 });
		split.leading.append(mainSlot);

		const rightScroll = new ScrollView();
		Object.assign(rightScroll.style, { flexBasis: 0, flexGrow: 1, flexShrink: 1 });
		rightScroll.append(new TextBlock("side content"));
		const rightInput = new TextArea();
		split.trailing.append(rightScroll, rightInput);
		split.trailing.hidden = true;

		const rootBox = new Box();
		Object.assign(rootBox.style, { flexDirection: "column" });
		rootBox.append(split);

		slotScreen.setLayoutRoot(mountedShell(rootBox));
		slotScreen.setFocus(slotted.composer);
		slotScreen.start();
		slotted.composer.textArea.value = "hello 世界";
		slotScreen.requestRender();
		await slotTerm.waitForRender();

		try {
			assert.deepStrictEqual(slotTerm.getViewport(), bareTerm.getViewport());
			assert.deepStrictEqual(slotTerm.getCursorPosition(), bareTerm.getCursorPosition());
			assert.deepStrictEqual(snapshotCells(slotTerm, cols, rows), snapshotCells(bareTerm, cols, rows));
		} finally {
			bareScreen.stop();
			slotScreen.stop();
		}
	});

	it("supports independent split scrolling, dual IME hardware cursors, search highlights, scrollbar coordinates, and root takeover round-trip", async () => {
		const cols = 80;
		const rows = 16;
		const term = new RecordingTerminal(cols, rows, { matchVisibleWidth: true });
		const screen = new TuiDomScreen(term, {
			wheelScrollLines: 3,
			scrollToEndIndicator: () => "↓ Jump",
		});

		const main = buildMainStack();
		const split = new SplitPane();
		split.sizedPane = "trailing";
		split.paneSize = 30;
		Object.assign(split.style, { flexBasis: 0, flexGrow: 1, flexShrink: 1 });
		const mainSlot = new AnsiComponentElement(main.stack);
		Object.assign(mainSlot.style, { flexBasis: 0, flexGrow: 1, flexShrink: 1 });
		split.leading.append(mainSlot);

		const sideScroll = new ScrollView();
		sideScroll.stickToBottom = true;
		Object.assign(sideScroll.style, {
			flexBasis: 0,
			flexGrow: 1,
			flexShrink: 1,
			scrollbarWidth: "thin",
			overscrollBehavior: "contain",
		});
		for (let i = 1; i <= 20; i++) {
			sideScroll.append(new TextBlock(`side line ${String(i).padStart(2, "0")}`));
		}
		const sideBox = new Box();
		Object.assign(sideBox.style, {
			borderStyle: "rounded",
			paddingLeft: 1,
			paddingRight: 1,
			flexShrink: 0,
		});
		const sideTextArea = new TextArea();
		Object.assign(sideTextArea.style, { minHeight: 1, maxHeight: 3 });
		sideBox.append(sideTextArea);
		split.trailing.append(sideScroll, sideBox);

		const shellBox = new Box();
		Object.assign(shellBox.style, { flexDirection: "column" });
		shellBox.append(split);
		const shell = mountedShell(shellBox);

		screen.setLayoutRoot(shell);
		screen.setFocus(main.composer);
		screen.start();
		await term.waitForRender();

		try {
			// 80 cols - 1 sash - 30 trailing = 49 leading (cols 0..48), sash at col 49, trailing at cols 50..79
			assert.strictEqual(split.leading.getBoundingClientRect().width, 49);
			assert.strictEqual(split.trailing.getBoundingClientRect().width, 30);
			assert.strictEqual(screen.document.scrollingElement !== null, true);

			let view = term.getViewport();
			for (let y = 0; y < rows; y++) {
				assert.strictEqual(term.getCell(49, y).chars, "│", `sash at col 49 row ${y}`);
			}
			// Left LegacyScrollView scrollbar sits at col 48 (right edge of left pane), right thin ScrollView thumb at col 79
			assert.ok(["│", "┃", "█"].includes(term.getCell(48, 2).chars), "left legacy scrollbar at col 48");
			const rightScrollHeight = sideScroll.getBoundingClientRect().height;
			const rightBarChars = Array.from({ length: rightScrollHeight }, (_, y) => term.getCell(79, y).chars);
			assert.ok(rightBarChars.includes("┃"), "right DOM thin scrollbar thumb at col 79");

			// Left composer IME physical cursor: empty -> ASCII -> CJK (+2 cols per character)
			const leftEmptyCursor = term.getCursorPosition();
			assert.strictEqual(leftEmptyCursor.x, 2);
			term.sendInput("ab");
			await term.waitForRender();
			assert.deepStrictEqual(term.getCursorPosition(), { x: leftEmptyCursor.x + 2, y: leftEmptyCursor.y });
			term.sendInput("中文");
			await term.waitForRender();
			assert.deepStrictEqual(term.getCursorPosition(), { x: leftEmptyCursor.x + 6, y: leftEmptyCursor.y });

			// Switch focus to right TextArea: physical hardware cursor moves to right pane and advances on ASCII + CJK
			sideTextArea.focus();
			await term.waitForRender();
			const rightEmptyCursor = term.getCursorPosition();
			assert.strictEqual(rightEmptyCursor.x, 50 + 2);
			assert.strictEqual(rightEmptyCursor.y, leftEmptyCursor.y);
			term.sendInput("hi");
			await term.waitForRender();
			assert.deepStrictEqual(term.getCursorPosition(), { x: rightEmptyCursor.x + 2, y: rightEmptyCursor.y });
			term.sendInput("测试");
			await term.waitForRender();
			assert.deepStrictEqual(term.getCursorPosition(), { x: rightEmptyCursor.x + 6, y: rightEmptyCursor.y });
			assert.strictEqual(main.composer.textArea.value, "ab中文");
			assert.strictEqual(sideTextArea.value, "hi测试");

			// Independent wheel scrolling: wheel over left pane only scrolls left LegacyScrollView
			const initialSideTop = sideScroll.scrollTop;
			const initialMainTop = main.legacyScroll.scrollTop;
			assert.ok(initialMainTop > 0);
			assert.ok(initialSideTop > 0);

			term.sendInput(sgrWheelUp(10, 3));
			await term.waitForRender();
			assert.strictEqual(main.legacyScroll.scrollTop, initialMainTop - 3);
			assert.strictEqual(sideScroll.scrollTop, initialSideTop);

			// Jump-to-bottom indicator centers inside left pane [0, 49)
			view = term.getViewport();
			const jumpRow = view.findIndex((line) => line.includes("↓ Jump"));
			assert.ok(jumpRow >= 0, "Jump indicator visible in left pane");
			const jumpCol = view[jumpRow]!.indexOf("↓ Jump");
			assert.ok(jumpCol > 0 && jumpCol + 6 < 48, `Jump indicator centered in left pane at col ${jumpCol}`);

			// Wheel over right pane only scrolls right DOM ScrollView
			const mainTopAfterLeftWheel = main.legacyScroll.scrollTop;
			term.sendInput(sgrWheelUp(60, 3));
			await term.waitForRender();
			assert.strictEqual(sideScroll.scrollTop, initialSideTop - 3);
			assert.strictEqual(main.legacyScroll.scrollTop, mainTopAfterLeftWheel);

			// Wheel back down on right pane does not leak overscroll to left pane
			for (let i = 0; i < 6; i++) term.sendInput(sgrWheelDown(60, 3));
			await term.waitForRender();
			assert.strictEqual(main.legacyScroll.scrollTop, mainTopAfterLeftWheel);

			// Ctrl+F / openSearch searches left primary LegacyScrollView and highlights match inside left pane
			screen.openSearch("TARGET_TOKEN");
			await term.waitForRender();
			view = term.getViewport();
			const matchRow = view.findIndex((line) => line.slice(0, 49).includes("TARGET_TOKEN"));
			assert.ok(matchRow >= 0, "Search scrolled left pane to TARGET_TOKEN");
			const matchCol = view[matchRow]!.indexOf("TARGET_TOKEN");
			assert.strictEqual(term.getCell(matchCol, matchRow).inverse, true, "Search match highlighted in left pane");
			assert.strictEqual(term.getCell(55, matchRow).inverse, false, "Search highlight never bleeds into right pane");
			screen.closeSearch();
			await term.waitForRender();

			// Fullscreen root takeover & restore cleans up projected slot and restores losslessly
			const takeoverComp: Component = {
				render: (w) => [`TAKEOVER_${w}`],
				invalidate: () => {},
			};
			screen.setLayoutRoot(takeoverComp);
			await term.waitForRender();
			assert.strictEqual(mainSlot.hidden, false);
			assert.ok(term.getViewport()[0]!.includes("TAKEOVER_80"));

			screen.setLayoutRoot(shell);
			screen.setFocus(main.composer);
			await term.waitForRender();
			assert.strictEqual(main.composer.textArea.value, "ab中文");
			assert.strictEqual(sideTextArea.value, "hi测试");
			assert.strictEqual(term.getCell(49, 0).chars, "│");
		} finally {
			screen.stop();
		}
	});

	it("leaves self-referencing AnsiComponentElement fallback leaves untouched inside hybrid DomComponents", async () => {
		class HybridFallbackBlock implements DomComponent {
			private box: Box | undefined;

			[DOM_ELEMENT](): Box {
				if (!this.box) {
					const root = new Box();
					root.append(new AnsiComponentElement(this));
					this.box = root;
				}
				return this.box;
			}

			render(width: number): string[] {
				return [`HYBRID_FALLBACK_${width}`];
			}

			invalidate(): void {}
		}

		const term = new RecordingTerminal(60, 10);
		const screen = new TuiDomScreen(term);
		const hybrid = new HybridFallbackBlock();
		const outerDom = new Box();
		outerDom.append(hybrid[DOM_ELEMENT]());
		const stack = new VStack();
		stack.addChild(mountedShell(outerDom), { basis: 0, grow: 1, shrink: 1, minSize: 1 });
		const split = new SplitPane();
		split.sizedPane = "trailing";
		split.paneSize = 20;
		const slot = new AnsiComponentElement(stack);
		Object.assign(slot.style, { flexBasis: 0, flexGrow: 1, flexShrink: 1 });
		split.leading.append(slot);
		split.trailing.append(new TextBlock("RIGHT_SIDE"));

		screen.setLayoutRoot(mountedShell(split));
		screen.start();
		await term.waitForRender();
		try {
			const lines = term.getViewport().join("\n");
			assert.ok(lines.includes("HYBRID_FALLBACK_39"), `expected hybrid fallback in ${lines}`);
			assert.ok(lines.includes("RIGHT_SIDE"));
		} finally {
			screen.stop();
		}
	});

	it("preserves a slotted DomComponent's own flex sizing when the AnsiComponentElement slot has no flex longhands", async () => {
		const term = new RecordingTerminal(40, 8);
		const screen = new TuiDomScreen(term);
		const fillBox = new Box();
		Object.assign(fillBox.style, { flexGrow: 1, flexBasis: 0 });
		fillBox.append(new TextBlock("TOP_ROW"));
		const domChild: DomComponent = {
			[DOM_ELEMENT]: () => fillBox,
			render: () => [],
			invalidate: () => {},
		};
		const outer = new Box();
		const bareSlot = new AnsiComponentElement(domChild);
		const footer = new TextBlock("BOTTOM_ROW");
		outer.append(bareSlot, footer);

		screen.setLayoutRoot(mountedShell(outer));
		screen.start();
		await term.waitForRender();
		try {
			assert.strictEqual(fillBox.getBoundingClientRect().height, 7);
			assert.strictEqual(footer.getBoundingClientRect().y, 7);
		} finally {
			screen.stop();
		}
	});
});
