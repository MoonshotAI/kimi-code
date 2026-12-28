import assert from "node:assert";
import { after, before, describe, it, type TestContext } from "node:test";
import { Box as LegacyBox } from "../src/components/box.ts";
import { HStack } from "../src/components/h-stack.ts";
import { ScrollView } from "../src/components/scroll-view.ts";
import { Text } from "../src/components/text.ts";
import { VStack } from "../src/components/v-stack.ts";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { AnsiComponentElement, DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { topLayerRects } from "../src/dom/document.ts";
import {
	Box,
	CellCanvas,
	type Element,
	type PaintContext,
	ScrollView as ScrollViewElement,
	topLayerOf,
} from "../src/dom/element.ts";
import { Popover } from "../src/dom/popover.ts";
import { TextBlock } from "../src/dom/text.ts";
import { Input } from "../src/dom/text-control.ts";
import type { ScreenLabels } from "../src/screen-labels.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import type { Component, TuiMouseEvent, TuiMouseEventResult } from "../src/tui.ts";
import { visibleWidth } from "../src/utils.ts";
import { withoutScrollbars } from "./dom-scroll-bars.ts";
import { TestTui } from "./test-tui.ts";

async function click(tui: TestTui, x: number, y: number): Promise<void> {
	tui.terminal.sendInput(`\x1b[<0;${x + 1};${y + 1}M`);
	tui.terminal.sendInput(`\x1b[<0;${x + 1};${y + 1}m`);
	await tui.flush();
}

function descendants(element: Element): Element[] {
	return [element, ...(element instanceof Box ? element.children.flatMap(descendants) : [])];
}

class TextCanvas extends CellCanvas {
	static override readonly reportsLayoutChanges = true;
	measurements = 0;
	layouts = 0;
	private lines: readonly string[];

	constructor(...lines: string[]) {
		super();
		this.lines = lines;
	}

	setLines(...lines: string[]): void {
		this.lines = lines;
		this.requestLayout();
	}

	protected override measureWidth(): number {
		return Math.max(0, ...this.lines.map((line) => visibleWidth(line)));
	}

	protected override measureHeight(): number {
		this.measurements++;
		return this.lines.length;
	}

	protected override beforeLayout(): void {
		this.layouts++;
	}

	protected override paint(context: PaintContext): void {
		this.lines.forEach((line, y) => context.writeLine(parseAnsiLine(line), 0, y));
	}
}

class Lines implements Component {
	renders = 0;
	readonly mouse: string[] = [];
	private lines: readonly string[];

	constructor(...lines: string[]) {
		this.lines = lines;
	}

	setLines(...lines: string[]): void {
		this.lines = lines;
	}

	render(): readonly string[] {
		this.renders++;
		return this.lines;
	}

	invalidate(): void {}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult {
		this.mouse.push(`${event.type} ${event.x},${event.y}`);
		return { handled: true };
	}
}

class Mounted implements DomComponent {
	readonly box = new Box();
	readonly mouse: string[] = [];
	renders = 0;
	lines: readonly string[];

	constructor(...lines: string[]) {
		this.lines = lines;
	}

	[DOM_ELEMENT](): Box {
		return this.box;
	}

	render(): readonly string[] {
		this.renders++;
		return this.lines;
	}

	invalidate(): void {}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult {
		this.mouse.push(`${event.type} ${event.x},${event.y}`);
		return { handled: true };
	}
}

class MountedStack extends VStack implements DomComponent {
	readonly box = new Box();

	[DOM_ELEMENT](): Box {
		return this.box;
	}
}

const EMPTY = { x: 0, y: 0, width: 0, height: 0 };

describe("TuiDomScreen mounted element trees", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("lays out and draws a component's element tree, with canvases and legacy components in it", async () => {
		const legacy = new Lines("\x1b[32mlegacy 1\x1b[39m", "legacy 2");
		const replaced = new AnsiComponentElement(legacy);
		const mounted = new Mounted();
		mounted.box.style.paddingLeft = 2;
		mounted.box.append(new TextCanvas("\x1b[31mnative\x1b[39m"), replaced, new TextCanvas("tail 1", "tail 2"));
		const view = new ScrollView(mounted, { scrollbar: "hidden" });
		const tui = new TestTui(20, 4);
		await tui.start();
		tui.host.setLayoutRoot(
			new VStack([
				{ component: new Text("top", 0, 0), basis: 1, shrink: 0 },
				{ component: view, basis: 0, grow: 1 },
			]),
		);

		assert.deepStrictEqual(await tui.draw(), ["top", "  native", "  legacy 1", "  legacy 2"]);
		assert.deepStrictEqual(replaced.getBoundingClientRect(), { x: 2, y: 2, width: 18, height: 2 });
		assert.deepStrictEqual(tui.cell(2, 1), { ...tui.cell(2, 1), chars: "n", fgMode: 1, fg: 1 });
		assert.deepStrictEqual(tui.cell(2, 2), { ...tui.cell(2, 2), chars: "l", fgMode: 1, fg: 2 });

		view.scrollBy(2);
		assert.deepStrictEqual(await tui.draw(), ["top", "  legacy 2", "  tail 1", "  tail 2"]);
		assert.deepStrictEqual(replaced.getBoundingClientRect(), { x: 2, y: 0, width: 18, height: 2 });

		legacy.setLines("legacy 1", "legacy 2", "legacy 3");
		tui.host.requestRender();
		await tui.flush();
		assert.deepStrictEqual(tui.screen(), ["top", "  legacy 2", "  legacy 3", "  tail 1"]);
		tui.stop();
	});

	it("sends mouse events on an AnsiComponentElement to its component, at the element's own coordinates", async () => {
		const legacy = new Lines("button 1", "button 2");
		const mounted = new Mounted();
		mounted.box.style.paddingLeft = 2;
		mounted.box.append(new TextCanvas("head"), new AnsiComponentElement(legacy), new TextCanvas("tail"));
		const view = new ScrollView(mounted, { scrollbar: "hidden" });
		const tui = new TestTui(20, 3);
		await tui.start();
		tui.host.setLayoutRoot(view);
		assert.deepStrictEqual(await tui.draw(), ["  head", "  button 1", "  button 2"]);

		await click(tui, 3, 2);
		assert.deepStrictEqual(legacy.mouse, ["press 1,1", "release 1,1", "click 1,1"]);
		await click(tui, 1, 0);
		assert.deepStrictEqual(mounted.mouse, ["press 1,0", "release 1,0", "click 1,0"]);

		legacy.mouse.length = 0;
		view.scrollBy(1);
		assert.deepStrictEqual(await tui.draw(), ["  button 1", "  button 2", "  tail"]);
		await click(tui, 3, 1);
		assert.deepStrictEqual(legacy.mouse, ["press 1,1", "release 1,1", "click 1,1"]);
		tui.stop();
	});

	it("mounts the element tree of a component in place of the components it contains", async () => {
		const child = new Lines("legacy child");
		const stack = new MountedStack([child]);
		const canvas = new TextCanvas("native");
		stack.box.append(canvas);
		const tui = new TestTui(20, 3);
		await tui.start();
		tui.host.setLayoutRoot(new VStack([{ component: stack, basis: "auto" }, new Text("after", 0, 0)]));

		assert.deepStrictEqual(await tui.draw(), ["native", "after", ""]);
		assert.deepStrictEqual(stack.box.children, [canvas]);
		assert.strictEqual(child.renders, 0);
		assert.ok(stack.box.isConnected);
		tui.stop();
	});

	it("takes the box out of the tree when its component leaves, and lets it size by its own style again", async () => {
		const mounted = new Mounted();
		const canvas = new TextCanvas("native");
		mounted.box.append(canvas);
		const holder = new LegacyBox({ padding: { left: 1 } });
		holder.addChild(mounted);
		const root = new VStack([{ component: holder, basis: 3 }, new Text("after", 0, 0)]);
		const tui = new TestTui(20, 5);
		await tui.start();
		tui.host.setLayoutRoot(root);
		assert.deepStrictEqual(await tui.draw(), [" native", "", "", "after", ""]);
		assert.deepStrictEqual(mounted.box.getBoundingClientRect(), { x: 1, y: 0, width: 19, height: 3 });

		holder.removeChild(mounted);
		assert.deepStrictEqual(await tui.draw(), ["", "", "", "after", ""]);
		assert.strictEqual(mounted.box.parentElement, null);
		assert.strictEqual(mounted.box.isConnected, false);
		assert.deepStrictEqual(canvas.getBoundingClientRect(), EMPTY);

		holder.addChild(mounted);
		assert.deepStrictEqual(await tui.draw(), [" native", "", "", "after", ""]);
		holder.removeChild(mounted);
		tui.document.root.append(mounted.box);
		assert.deepStrictEqual(await tui.draw(), ["", "", "", "after", "native"]);
		assert.strictEqual(mounted.box.parentElement, tui.document.root);
		assert.deepStrictEqual(mounted.box.getBoundingClientRect(), { x: 0, y: 4, width: 20, height: 1 });

		mounted.box.remove();
		holder.addChild(mounted);
		assert.deepStrictEqual(await tui.draw(), [" native", "", "", "after", ""]);
		root.removeChild(holder);
		assert.deepStrictEqual(await tui.draw(), ["after", "", "", "", ""]);
		assert.strictEqual(mounted.box.parentElement, null);
		assert.strictEqual(mounted.box.isConnected, false);
		tui.stop();
	});

	it("takes the element trees out of the document while stopped, and puts them back on the first frame after start", async () => {
		const mounted = new Mounted();
		mounted.box.append(new TextCanvas("native"));
		const tui = new TestTui(20, 2);
		await tui.start();
		tui.host.setLayoutRoot(new VStack([{ component: mounted, basis: 1 }, new Text("after", 0, 0)]));
		assert.deepStrictEqual(await tui.draw(), ["native", "after"]);
		assert.strictEqual(mounted.box.isConnected, true);

		tui.stop();
		assert.strictEqual(mounted.box.isConnected, false);

		await tui.start();
		assert.deepStrictEqual(await tui.draw(), ["native", "after"]);
		assert.strictEqual(mounted.box.isConnected, true);
		tui.stop();
	});

	it("keeps the box of a component in a box with no room inside, and shows it once it moves out", async () => {
		const mounted = new Mounted();
		mounted.box.append(new TextCanvas("native"));
		const collapsed = new LegacyBox({ padding: { top: 1 } });
		collapsed.addChild(mounted);
		const tui = new TestTui(10, 3);
		await tui.start();
		tui.host.setLayoutRoot(
			new VStack([
				{ component: new Text("top", 0, 0), basis: 1, shrink: 0 },
				{ component: collapsed, basis: 0, shrink: 0 },
			]),
		);
		assert.deepStrictEqual(await tui.draw(), ["top", "", ""]);
		assert.strictEqual(mounted.box.hidden, false);

		tui.host.setLayoutRoot(new ScrollView(mounted, { primary: true }));
		assert.deepStrictEqual(await tui.draw(), ["native", "", ""]);

		mounted.box.hidden = true;
		tui.host.setLayoutRoot(
			new VStack([
				{ component: new Text("top", 0, 0), basis: 1, shrink: 0 },
				{ component: collapsed, basis: 2, shrink: 0 },
			]),
		);
		assert.deepStrictEqual(await tui.draw(), ["top", "", ""]);
		assert.strictEqual(mounted.box.hidden, true);
		tui.stop();
	});

	it("shows the lines of a component that shows a second time, since its box has one place", async () => {
		const mounted = new Mounted("rendered");
		mounted.box.append(new TextCanvas("native"));
		const tui = new TestTui(20, 3);
		await tui.start();
		tui.host.setLayoutRoot(
			new VStack([
				{ component: mounted, basis: 1 },
				{ component: mounted, basis: 1 },
			]),
		);
		assert.deepStrictEqual(await tui.draw(), ["native", "rendered", ""]);
		assert.deepStrictEqual(await tui.draw(), ["native", "rendered", ""]);
		tui.stop();
	});

	it("leaves an unchanged element tree laid out as it was, and measures legacy components on every frame", async () => {
		const status = new Lines("status");
		const first = new TextCanvas("first");
		const legacy = new Lines("legacy");
		const last = new TextCanvas("last");
		const mounted = new Mounted();
		mounted.box.append(first, new AnsiComponentElement(legacy), last);
		const view = new ScrollView(mounted, { scrollbar: "hidden" });
		const tui = new TestTui(10, 3);
		await tui.start();
		tui.host.setLayoutRoot(
			new VStack([
				{ component: status, basis: 1, shrink: 0 },
				{ component: view, basis: 0, grow: 1 },
			]),
		);
		assert.deepStrictEqual(await tui.draw(), ["status", "first", "legacy"]);
		const counts = () => ({
			status: status.renders,
			legacy: legacy.renders,
			canvasMeasurements: first.measurements + last.measurements,
			canvasLayouts: first.layouts + last.layouts,
		});
		const before = counts();

		for (let frame = 1; frame <= 3; frame++) {
			status.setLines(`status ${frame}`);
			await tui.draw();
		}
		assert.deepStrictEqual(counts(), { ...before, status: before.status + 3, legacy: before.legacy + 3 });

		tui.host.scrollBy(1);
		await tui.flush();
		assert.deepStrictEqual(tui.screen(), ["status 3", "legacy", "last"]);
		assert.deepStrictEqual(counts(), { ...before, status: before.status + 3, legacy: before.legacy + 3 });

		const firstCounts = [first.measurements, first.layouts];
		const lastLayouts = last.layouts;
		last.setLines("last", "grown");
		assert.deepStrictEqual(await tui.draw(), ["status 3", "legacy", "last"]);
		tui.host.scrollBy(1);
		await tui.flush();
		assert.deepStrictEqual(tui.screen(), ["status 3", "last", "grown"]);
		assert.deepStrictEqual([first.measurements, first.layouts], firstCounts);
		assert.strictEqual(last.layouts, lastLayouts + 1);
		tui.stop();
	});

	it("shows the rows a legacy component renders now, and moves what follows it only when it has more", async () => {
		const legacy = new Lines("legacy 1", "legacy 2");
		const first = new TextCanvas("first");
		const last = new TextCanvas("last");
		const mounted = new Mounted();
		mounted.box.append(first, new AnsiComponentElement(legacy), last);
		const tui = new TestTui(10, 4);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(mounted, { scrollbar: "hidden" }));
		assert.deepStrictEqual(await tui.draw(), ["first", "legacy 1", "legacy 2", "last"]);
		const places = () => [first.getBoundingClientRect(), last.getBoundingClientRect()];
		const before = places();
		const measurements = first.measurements + last.measurements;

		legacy.setLines("legacy A", "legacy B");
		assert.deepStrictEqual(await tui.draw(), ["first", "legacy A", "legacy B", "last"]);
		assert.deepStrictEqual(places(), before, "the rows take the same place, so nothing around them moves");

		legacy.setLines("legacy A");
		assert.deepStrictEqual(await tui.draw(), ["first", "legacy A", "last", ""]);
		assert.deepStrictEqual(places(), [before[0], { ...before[1]!, y: before[1]!.y - 1 }]);

		legacy.setLines("legacy A", "legacy B", "legacy C");
		assert.deepStrictEqual(await tui.draw(), ["first", "legacy A", "legacy B", "legacy C"]);
		assert.deepStrictEqual(places(), [before[0], { ...before[1]!, y: before[1]!.y + 1 }]);
		assert.strictEqual(first.measurements + last.measurements, measurements);
		tui.stop();
	});

	it("draws legacy components and a mounted tree that share a row, each in its own cells, under a scroll bar", async () => {
		const mounted = new Mounted("\x1b[31mnative\x1b[39m");
		mounted.box.append(new TextCanvas("\x1b[31mnative\x1b[39m"));
		const row = new HStack([
			{ component: new Text("\x1b[32mlegacy\x1b[39m", 0, 0), basis: 7, shrink: 0 },
			{ component: mounted, basis: 0, grow: 1 },
		]);
		const tui = new TestTui(20, 2);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(row, { scrollbar: "always" }));

		assert.deepStrictEqual(await tui.draw(), ["legacy native      ┃", "                   ┃"]);
		assert.deepStrictEqual(tui.cell(0, 0), { ...tui.cell(0, 0), chars: "l", fgMode: 1, fg: 2 });
		assert.deepStrictEqual(tui.cell(7, 0), { ...tui.cell(7, 0), chars: "n", fgMode: 1, fg: 1 });
		tui.stop();
	});

	it("gives a legacy stack the rows of the element tree in it, when the tree takes more rows than its component renders", async () => {
		const mounted = new Mounted("rendered");
		mounted.box.append(new TextCanvas("first", "second", "last"));
		const tui = new TestTui(10, 5);
		await tui.start();
		tui.host.setLayoutRoot(new VStack([{ component: new Text("top", 0, 0), basis: 0, grow: 1 }, new VStack([mounted])]));
		assert.deepStrictEqual(await tui.draw(), ["top", "", "first", "second", "last"]);
		tui.stop();
	});

	it("gives a legacy box or row the rows of the element tree in it, when they are more than its component renders", async () => {
		const tree = () => {
			const mounted = new Mounted("rendered");
			mounted.box.append(new TextCanvas("first", "second", "last"));
			return mounted;
		};
		const box = new LegacyBox({ padding: { left: 1 } });
		box.addChild(tree());
		const row = new HStack([
			{ component: new Text("|", 0, 0), basis: 1, shrink: 0 },
			{ component: tree(), basis: 0, grow: 1 },
		]);
		const tui = new TestTui(10, 5);
		await tui.start();
		const screens: string[][] = [];
		for (const container of [box, row]) {
			tui.host.setLayoutRoot(new VStack([{ component: new Text("top", 0, 0), basis: 0, grow: 1 }, container]));
			screens.push(await tui.draw());
		}
		assert.deepStrictEqual(screens, [
			["top", "", " first", " second", " last"],
			["top", "", "|first", " second", " last"],
		]);
		tui.stop();
	});

	it("scrolls a capped legacy scroll view through all the rows of the element tree in a stack in it", async () => {
		const mounted = new Mounted("rendered");
		mounted.box.append(new TextCanvas("first", "second", "last"));
		const view = new ScrollView(new VStack([mounted]), { scrollbar: "hidden" });
		const tui = new TestTui(10, 3);
		await tui.start();
		tui.host.setLayoutRoot(
			new VStack([{ component: new Text("top", 0, 0), basis: 0, grow: 1 }, { component: view, maxSize: 2 }]),
		);
		assert.deepStrictEqual(await tui.draw(), ["top", "first", "second"]);
		view.scrollBy(1);
		assert.deepStrictEqual(await tui.draw(), ["top", "second", "last"]);
		tui.stop();
	});

	it("keeps a capped body whole under an element tree that takes more rows than its component renders", async () => {
		const head = new Mounted("head");
		head.box.append(new TextCanvas("head 1", "head 2"));
		const panel = new VStack([
			{ component: head, shrink: 0 },
			{
				component: new ScrollView(new Lines("body 1", "body 2", "body 3"), { scrollbar: "hidden" }),
				shrink: 1,
				minSize: 0,
				maxSize: 2,
			},
			{ component: new Text("foot", 0, 0), shrink: 0 },
		]);
		const tui = new TestTui(10, 7);
		await tui.start();
		tui.host.setLayoutRoot(new VStack([{ component: new Text("top", 0, 0), basis: 0, grow: 1 }, panel]));
		assert.deepStrictEqual(await tui.draw(), ["top", "", "head 1", "head 2", "body 1", "body 2", "foot"]);
		tui.stop();
	});

	it("measures a legacy stack with no element tree in it by its lines, its capped body included, beside a tree", async () => {
		const footer = new Mounted("footer");
		footer.box.append(new TextCanvas("footer"));
		const panel = new VStack([
			{ component: new Text("head", 0, 0), shrink: 0 },
			{
				component: new ScrollView(new Lines("body 1", "body 2", "body 3"), { scrollbar: "hidden" }),
				shrink: 1,
				minSize: 0,
				maxSize: 2,
			},
			{ component: new Text("foot", 0, 0), shrink: 0 },
		]);
		const tui = new TestTui(10, 7);
		await tui.start();
		tui.host.setLayoutRoot(
			new VStack([{ component: new Text("top", 0, 0), basis: 0, grow: 1 }, new VStack([panel, footer])]),
		);
		assert.deepStrictEqual(await tui.draw(), ["top", "", "head", "body 1", "body 2", "foot", "footer"]);
		tui.stop();
	});
});

describe("TuiDomScreen scroll content lines", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("never renders a mounted tree as lines, not even for a prompt key", async () => {
		const mounted = new Mounted("first", "second", "third", "fourth");
		mounted.box.append(new TextCanvas("first", "second"), new TextCanvas("third", "fourth"));
		const status = new Lines("status");
		const tui = new TestTui(20, 3);
		await tui.start();
		tui.host.setLayoutRoot(
			new VStack([
				{ component: status, basis: 1, shrink: 0 },
				{ component: new ScrollView(mounted, { primary: true, scrollbar: "hidden" }), basis: 0, grow: 1 },
			]),
		);
		assert.deepStrictEqual(await tui.draw(), ["status", "first", "second"]);
		status.setLines("status 2");
		assert.deepStrictEqual(await tui.draw(), ["status 2", "first", "second"]);
		tui.host.scrollBy(2);
		await tui.flush();
		assert.deepStrictEqual(tui.screen(), ["status 2", "third", "fourth"]);
		status.setLines("status 3");
		assert.deepStrictEqual(await tui.draw(), ["status 3", "third", "fourth"]);

		tui.terminal.sendInput("\x1b[1;6A");
		await tui.flush();
		status.setLines("status 4");
		await tui.draw();
		assert.strictEqual(mounted.renders, 0);
		tui.stop();
	});

	it("highlights a search match at the columns where a mounted tree paints it", async () => {
		const lines = ["one needle", "two", "needle three"];
		const box = new Box();
		box.append(
			...lines.map((line) => {
				const row = new Box();
				row.style.flexDirection = "row";
				const spacer = new Box();
				spacer.style.flexGrow = 1;
				row.append(spacer, new TextBlock(line));
				return row;
			}),
		);
		const body: DomComponent = {
			[DOM_ELEMENT]: () => box,
			render: () => [],
			invalidate: () => {},
		};
		const tui = new TestTui(20, 6);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(body, { primary: true, scrollbar: "always" }));
		await tui.draw();
		tui.host.openSearch("needle");
		await tui.flush();
		const highlighted = [...Array(20).keys()].filter((x) => tui.cell(x, 0).inverse);
		assert.deepStrictEqual(highlighted, [13, 14, 15, 16, 17, 18]);
		tui.stop();
	});

	it("highlights search matches over the text a mounted tree paints, which keeps its colors", async () => {
		const lines = ["\x1b[31mone needle\x1b[39m", "a", "b", "c", "d", "two needle"];
		const mounted = new Mounted();
		mounted.box.append(new AnsiComponentElement(new Lines(...lines)));
		const tui = new TestTui(20, 6);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(mounted, { primary: true, scrollbar: "always" }));
		await tui.draw();
		tui.host.openSearch("needle");
		await tui.flush();

		const screen = tui.screen();
		assert.deepStrictEqual([screen[0], screen[5]], ["one needle         ┃", "two needle         ┃"]);
		const columns = [...Array(20).keys()];
		assert.deepStrictEqual(columns.filter((x) => tui.cell(x, 0).inverse), [4, 5, 6, 7, 8, 9]);
		assert.deepStrictEqual(tui.cell(4, 0), { ...tui.cell(4, 0), chars: "n", fgMode: 1, fg: 1, bold: true });
		assert.deepStrictEqual(columns.filter((x) => tui.cell(x, 5).underline), [4, 5, 6, 7, 8, 9]);
		tui.stop();
	});

	it("keeps a selection on its words when an effect adds or removes padding above them", async () => {
		const copied: string[] = [];
		const tui = new TestTui(30, 6, {
			copyOnSelect: false,
			copySelection: async (text) => {
				copied.push(text);
				return true;
			},
		});
		const unpinned = ["", "alpha", "beta"];
		const pinned = ["alpha", "beta"];
		let lines = unpinned;
		const box = new Box();
		box.style.paddingTop = 1;
		box.append(new TextBlock(pinned.join("\n")));
		const body: DomComponent = { [DOM_ELEMENT]: () => box, render: () => lines, invalidate: () => {} };
		const header = new Lines();
		tui.host.setLayoutRoot(
			new VStack([
				{ component: header, shrink: 0 },
				{ component: new ScrollView(body), basis: 0, grow: 1 },
			]),
		);
		let requested = unpinned;
		tui.host.addLayoutEffect(() => {
			if (lines === requested) return;
			lines = requested;
			box.style.paddingTop = requested === pinned ? 0 : 1;
			header.setLines(...(requested === pinned ? ["heading"] : []));
			tui.host.requestRender();
		});
		await tui.start();
		for (let click = 0; click < 2; click++) {
			tui.terminal.sendInput("\x1b[<0;2;2M");
			tui.terminal.sendInput("\x1b[<0;2;2m");
		}
		requested = pinned;
		tui.host.renderNow();
		await tui.host.copyActiveSelectionToClipboard();
		requested = unpinned;
		tui.host.renderNow();
		await tui.host.copyActiveSelectionToClipboard();
		assert.deepStrictEqual(copied, ["alpha", "alpha"]);
		tui.stop();
	});
});

/** A TuiDomScreen showing, on row 4, 20 columns of a 30-column line in a scroll view scrolled `scrollLeft` sideways. */
async function sideways(scrollLeft: number) {
	const mounted = new Mounted();
	// Rows 1 to 3 show the search box.
	mounted.box.style.paddingTop = 4;
	const view = new ScrollViewElement();
	Object.assign(view.style, { width: 20, height: 1 });
	withoutScrollbars(view);
	const line = new TextBlock("alpha needle beta needle omega");
	line.style.width = 30;
	view.append(line);
	view.scrollLeft = scrollLeft;
	mounted.box.append(view);
	const tui = new TestTui(40, 8);
	await tui.start();
	tui.host.setLayoutRoot(new ScrollView(mounted, { primary: true, scrollbar: "hidden" }));
	await tui.draw();
	return { tui, view };
}

/** The columns of row `y` that show the current search match, and those that show the others. */
function searchMarks(tui: TestTui, y: number): { current: number[]; other: number[] } {
	const columns = [...Array(tui.terminal.columns).keys()];
	return {
		current: columns.filter((x) => tui.cell(x, y).inverse && tui.cell(x, y).bold),
		other: columns.filter((x) => tui.cell(x, y).underline),
	};
}

describe("TuiDomScreen search", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	const columns = [...Array(40).keys()];

	it("finds matches in the text of the elements, not in the lines the component renders", async () => {
		const mounted = new Mounted("stale lines");
		mounted.box.append(new TextBlock("alpha needle"), new AnsiComponentElement(new Lines("legacy \x1b[1mneedle\x1b[22m")));
		const tui = new TestTui(80, 8);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(mounted, { primary: true, scrollbar: "hidden" }));
		await tui.draw();
		tui.host.openSearch("needle");
		await tui.flush();

		assert.ok(tui.screen().some((line) => line.includes(" 1/2 ")));
		assert.deepStrictEqual(
			columns.filter((x) => tui.cell(x, 0).inverse && tui.cell(x, 0).bold),
			[6, 7, 8, 9, 10, 11],
		);
		assert.deepStrictEqual(
			columns.filter((x) => tui.cell(x, 1).underline),
			[7, 8, 9, 10, 11, 12],
		);
		tui.host.openSearch("stale");
		await tui.flush();
		assert.ok(tui.screen().some((line) => line.includes(" No matches ")));
		assert.strictEqual(mounted.renders, 0);
		tui.stop();
	});

	it("leaves a match unmarked where an element painted later covers it, when the search opens after frames without one", async () => {
		const mounted = new Mounted();
		const cover = new TextBlock("[x]");
		Object.assign(cover.style, { position: "absolute", top: 0, left: 8 });
		mounted.box.append(new TextBlock("alpha needle beta"), cover);
		const tui = new TestTui(40, 8);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(mounted, { primary: true, scrollbar: "hidden" }));
		await tui.draw();
		assert.strictEqual((await tui.draw())[0], "alpha ne[x]e beta");
		tui.host.openSearch("needle");
		await tui.flush();

		assert.deepStrictEqual(searchMarks(tui, 0), { current: [6, 7, 11], other: [] });
		tui.stop();
	});

	it("leaves a zero-width character of a TextBlock out of the text it searches, as the screen shows none", async () => {
		const mounted = new Mounted();
		mounted.box.append(new TextBlock("a\u200Bb c"), new TextBlock("x\uFEFFy"));
		const tui = new TestTui(40, 8);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(mounted, { primary: true, scrollbar: "hidden" }));
		await tui.draw();
		assert.deepStrictEqual(tui.screen().slice(0, 2), ["ab c", "xy"]);
		const find = async (query: string, y: number) => {
			tui.host.openSearch(query);
			await tui.flush();
			const result = tui.screen().join("\n").match(/\d+\/\d+|No matches/)?.[0];
			return [result, columns.filter((x) => tui.cell(x, y).inverse)];
		};

		assert.deepStrictEqual(await find("b c", 0), ["1/1", [1, 3]]);
		assert.deepStrictEqual(await find("bc", 0), ["No matches", []]);
		assert.deepStrictEqual(await find("ab", 0), ["1/1", [0, 1]]);
		assert.deepStrictEqual(await find("xy", 1), ["1/1", [0, 1]]);
		assert.deepStrictEqual(await find("x y", 1), ["No matches", []]);
		tui.stop();
	});

	it("finds no match under the ellipsis of a lineClamp or in the rows it hides, as the screen shows neither", async () => {
		const cut = new TextBlock("abcdefgh\nnext");
		Object.assign(cut.style, { width: 6, lineClamp: 1 });
		const clamped = new TextBlock("one\nneedle");
		Object.assign(clamped.style, { lineClamp: 1, flexGrow: 1 });
		const tall = new Box();
		Object.assign(tall.style, { width: 1, height: 3 });
		const row = new Box();
		row.style.flexDirection = "row";
		row.append(clamped, tall);
		const mounted = new Mounted();
		mounted.box.append(cut, row);
		const tui = new TestTui(40, 8);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(mounted, { primary: true, scrollbar: "hidden" }));
		await tui.draw();
		assert.deepStrictEqual(tui.screen().slice(0, 4), ["abcde…", "one…", "", ""]);
		const find = async (query: string) => {
			tui.host.openSearch(query);
			await tui.flush();
			return tui.screen().join("\n").match(/\d+\/\d+|No matches/)?.[0];
		};

		assert.deepStrictEqual(
			[await find("abcde"), await find("def"), await find("one"), await find("needle")],
			["1/1", "No matches", "1/1", "No matches"],
		);
		tui.stop();
	});

	it("follows text that changes, moves and wraps again while the search is open", async () => {
		const block = new TextBlock("alpha");
		const legacy = new Lines("one");
		const mounted = new Mounted();
		// Rows 1 to 3 show the search box.
		mounted.box.style.paddingTop = 4;
		mounted.box.append(block, new AnsiComponentElement(legacy));
		const tui = new TestTui(40, 10);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(mounted, { primary: true, scrollbar: "hidden" }));
		await tui.draw();
		tui.host.openSearch("needle");
		await tui.flush();
		const result = () => tui.screen()[2]?.match(/\d+\/\d+|No matches/)?.[0];
		const marked = (y: number) => columns.filter((x) => tui.cell(x, y).underline || tui.cell(x, y).inverse);
		assert.strictEqual(result(), "No matches");

		block.textContent = "alpha needle";
		await tui.flush();
		assert.strictEqual(result(), "1/1");
		assert.deepStrictEqual(marked(4), [6, 7, 8, 9, 10, 11]);

		legacy.setLines("one needle");
		await tui.draw();
		assert.strictEqual(result(), "1/2");
		assert.deepStrictEqual(marked(5), [4, 5, 6, 7, 8, 9]);

		block.textContent = "first\nalpha needle";
		await tui.flush();
		assert.strictEqual(result(), "1/2");
		assert.deepStrictEqual([marked(4), marked(5), marked(6)], [[], [6, 7, 8, 9, 10, 11], [4, 5, 6, 7, 8, 9]]);

		await tui.resize(10, 10);
		assert.deepStrictEqual(tui.screen().slice(4, 8), ["first", "alpha", "needle", "one needle"]);
		assert.deepStrictEqual([marked(5), marked(6), marked(7)], [[], [0, 1, 2, 3, 4, 5], [4, 5, 6, 7, 8, 9]]);
		tui.stop();
	});

	it("follows the text a legacy scroll view in the content shows as the wheel scrolls it", async () => {
		const lines = ["in0 needle", "in1", "in2", "in3 x needle", "in4 yy needle"].join("\n");
		const inner = new ScrollView(new Text(lines, 0, 0), { scrollbar: "hidden" });
		const content = new VStack([new Text("alpha needle", 0, 0), { component: inner, basis: 2 }, new Text("omega", 0, 0)]);
		const tui = new TestTui(80, 8);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(content, { primary: true, scrollbar: "hidden" }));
		await tui.draw();
		tui.host.openSearch("needle");
		await tui.flush();
		tui.terminal.sendInput("\x1b[B");
		await tui.draw();
		// A new result in the search box asks for a frame that lays the content out again: draw it, so that the frames
		// after the wheel only scroll.
		await tui.draw();
		const shown = () => tui.screen().slice(0, 4).map((line) => line.slice(0, 20).trimEnd());
		const result = () => tui.screen()[2]?.match(/\d+\/\d+/)?.[0];
		const current = (y: number) => columns.filter((x) => tui.cell(x, y).inverse && tui.cell(x, y).bold);
		const other = (y: number) => columns.filter((x) => tui.cell(x, y).underline);
		assert.deepStrictEqual(shown(), ["alpha needle", "in0 needle", "in1", "omega"]);
		assert.strictEqual(result(), "2/2");
		assert.deepStrictEqual([other(0), current(1)], [[6, 7, 8, 9, 10, 11], [4, 5, 6, 7, 8, 9]]);

		for (let line = 0; line < 3; line++) tui.terminal.sendInput("\x1b[<65;3;2M");
		await tui.flush();
		assert.deepStrictEqual(shown(), ["alpha needle", "in3 x needle", "in4 yy needle", "omega"]);
		assert.strictEqual(result(), "2/3");
		assert.deepStrictEqual(
			[other(0), current(1), other(2)],
			[[6, 7, 8, 9, 10, 11], [6, 7, 8, 9, 10, 11], [7, 8, 9, 10, 11, 12]],
		);
		tui.stop();
	});

	it("finds and highlights matches where a scroll view in the content scrolled them sideways", async () => {
		const { tui } = await sideways(6);
		assert.strictEqual(tui.screen()[4], "needle beta needle o");
		tui.host.openSearch("needle");
		await tui.flush();
		assert.match(tui.screen()[2] ?? "", / 1\/2 /);
		assert.deepStrictEqual(searchMarks(tui, 4), { current: [0, 1, 2, 3, 4, 5], other: [12, 13, 14, 15, 16, 17] });
		tui.stop();
	});

	it("reads the content again after a scroll view in it scrolls sideways", async () => {
		const { tui, view } = await sideways(0);
		tui.host.openSearch("needle");
		await tui.flush();
		assert.match(tui.screen()[2] ?? "", / 1\/1 /);
		assert.deepStrictEqual(searchMarks(tui, 4), { current: [6, 7, 8, 9, 10, 11], other: [] });

		view.scrollLeft = 6;
		await tui.draw();
		assert.strictEqual(tui.screen()[4], "needle beta needle o");
		assert.match(tui.screen()[2] ?? "", / 1\/2 /);
		assert.deepStrictEqual(searchMarks(tui, 4), { current: [0, 1, 2, 3, 4, 5], other: [12, 13, 14, 15, 16, 17] });
		tui.stop();
	});

	it("follows the text a view in the content shows after the wheel scrolls it sideways, with Shift held or not", async (t: TestContext) => {
		let now = 1000;
		t.mock.method(performance, "now", () => now);
		const { tui, view } = await sideways(0);
		Object.assign(view.style, { overflowX: "auto", overflowY: "hidden" });
		await tui.draw();
		tui.host.openSearch("needle");
		await tui.flush();
		assert.match(tui.screen()[2] ?? "", / 1\/1 /);
		/** Sends `count` wheel reports with button code `button` over the view, 16 ms apart. */
		const turn = async (button: number, count: number) => {
			for (let sent = 0; sent < count; sent++) {
				now += 16;
				tui.terminal.sendInput(`\x1b[<${button};3;5M`);
			}
			await tui.draw();
		};

		// The sideways wheel scrolls a column a report, and shows the second needle whole.
		await turn(67, 4);
		assert.strictEqual(tui.screen()[4], "a needle beta needle");
		assert.match(tui.screen()[2] ?? "", / 1\/2 /);
		assert.deepStrictEqual(searchMarks(tui, 4), { current: [2, 3, 4, 5, 6, 7], other: [14, 15, 16, 17, 18, 19] });

		// Shift and the wheel down scroll two columns a report, and cut the first needle.
		await turn(69, 2);
		assert.strictEqual(tui.screen()[4], "edle beta needle ome");
		assert.match(tui.screen()[2] ?? "", / 1\/1 /);
		assert.deepStrictEqual(searchMarks(tui, 4), { current: [10, 11, 12, 13, 14, 15], other: [] });
		tui.stop();
	});

	it("matches across the space between two elements on a row and stops at a border", async () => {
		const row = new Box();
		row.style.flexDirection = "row";
		row.style.alignItems = "center";
		const framed = new Box();
		framed.style.borderStyle = "solid";
		framed.append(new TextBlock("gamma"));
		row.append(new TextBlock("alpha "), new TextBlock("beta"), framed, new TextBlock("delta"));
		const mounted = new Mounted();
		mounted.box.append(row);
		const tui = new TestTui(80, 8);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(mounted, { primary: true, scrollbar: "hidden" }));
		await tui.draw();
		assert.deepStrictEqual(tui.screen().slice(0, 3), ["          ┌─────┐", "alpha beta│gamma│delta", "          └─────┘"]);

		tui.host.openSearch("alpha beta");
		await tui.flush();
		assert.ok(tui.screen().some((line) => line.includes(" 1/1 ")));
		assert.deepStrictEqual(
			columns.filter((x) => tui.cell(x, 1).inverse),
			[0, 1, 2, 3, 4, 6, 7, 8, 9],
		);
		tui.host.openSearch("beta gamma");
		await tui.flush();
		assert.ok(tui.screen().some((line) => line.includes(" No matches ")));
		tui.host.openSearch("betagamma");
		await tui.flush();
		assert.ok(tui.screen().some((line) => line.includes(" No matches ")));
		tui.stop();
	});

	it("leaves the cells of a scroll bar without highlights, and highlights the last column while the bar is hidden", async () => {
		const mounted = new Mounted();
		// Rows 1 to 3 show the search box.
		mounted.box.style.paddingTop = 4;
		const rows = Array.from({ length: 12 }, (_, index) => (index === 2 ? `${"x".repeat(14)}needle` : `row ${index}`));
		mounted.box.append(...rows.map((row) => new TextBlock(row)));
		const view = new ScrollView(mounted, { primary: true, scrollbar: "auto" });
		const tui = new TestTui(20, 10);
		await tui.start();
		tui.host.setLayoutRoot(view);
		await tui.draw();
		tui.host.openSearch("needle");
		await tui.flush();
		const marked = (y: number) =>
			[...Array(20).keys()].filter((x) => tui.cell(x, y).underline || tui.cell(x, y).inverse);
		assert.strictEqual(tui.screen()[6], `${"x".repeat(14)}needle`);
		assert.deepStrictEqual(marked(6), [14, 15, 16, 17, 18, 19]);

		// Scrolling shows the bar over the last column for a while.
		view.scrollBy(1);
		await tui.flush();
		assert.match(tui.cell(19, 5).chars, /^[│┃█]$/);
		assert.deepStrictEqual(marked(5), [14, 15, 16, 17, 18]);
		tui.stop();
	});

	it("finds and highlights text where its insets move it, in flow and positioned absolutely", async () => {
		const mounted = new Mounted();
		// Rows 1 to 3 show the search box.
		mounted.box.style.paddingTop = 4;
		const holder = new Box();
		const placed = new TextBlock("beta needle");
		Object.assign(placed.style, { position: "absolute", top: 2, left: 20 });
		holder.append(new TextBlock("holder"), placed);
		const gap = new Box();
		gap.style.height = 3;
		const moved = new TextBlock("alpha needle");
		Object.assign(moved.style, { top: -1, left: 6 });
		mounted.box.append(new TextBlock("first row"), holder, gap, moved, new TextBlock("last row"));
		const tui = new TestTui(40, 12);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(mounted, { primary: true, scrollbar: "hidden" }));
		await tui.draw();
		// Laid out on rows 5 and 9, the blocks show on rows 7 and 8.
		assert.deepStrictEqual(
			tui.screen().slice(4, 11),
			["first row", "holder", "", `${" ".repeat(20)}beta needle`, `${" ".repeat(6)}alpha needle`, "", "last row"],
		);

		tui.host.openSearch("needle");
		await tui.flush();
		const current = (y: number) => columns.filter((x) => tui.cell(x, y).inverse && tui.cell(x, y).bold);
		const other = (y: number) => columns.filter((x) => tui.cell(x, y).underline);
		assert.match(tui.screen()[2] ?? "", / 1\/2 /);
		assert.deepStrictEqual(current(7), [25, 26, 27, 28, 29, 30]);
		assert.deepStrictEqual(other(8), [12, 13, 14, 15, 16, 17]);

		tui.terminal.sendInput("\x1b[B");
		await tui.flush();
		assert.match(tui.screen()[2] ?? "", / 2\/2 /);
		assert.deepStrictEqual(current(8), [12, 13, 14, 15, 16, 17]);
		assert.deepStrictEqual(other(7), [25, 26, 27, 28, 29, 30]);
		for (const y of [5, 9]) assert.deepStrictEqual([...current(y), ...other(y)], []);
		tui.stop();
	});

	it("shows the search box in the top layer, at the top right, 40% of the screen wide and at least 32 columns", async () => {
		const mounted = new Mounted();
		mounted.box.append(new TextBlock("alpha needle"));
		const tui = new TestTui(60, 8);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(mounted, { primary: true, scrollbar: "hidden" }));
		await tui.draw();
		tui.terminal.sendInput("\x06");
		await tui.flush();
		const boxes = () => topLayerRects(tui.document).map(({ rect }) => ({ ...rect }));
		assert.deepStrictEqual(boxes(), [{ x: 27, y: 1, width: 32, height: 3 }]);
		assert.deepStrictEqual(tui.screen()[1], `${" ".repeat(27)}┌${"─".repeat(30)}┐`);
		const [layer] = topLayerOf(tui.document.root);
		assert.ok(layer && descendants(layer).some((element) => element instanceof Input));

		await tui.resize(80, 8);
		assert.deepStrictEqual(boxes(), [{ x: 47, y: 1, width: 32, height: 3 }]);
		await tui.resize(120, 8);
		assert.deepStrictEqual(boxes(), [{ x: 71, y: 1, width: 48, height: 3 }]);
		assert.deepStrictEqual(tui.screen()[1], `${" ".repeat(71)}┌${"─".repeat(46)}┐`);

		tui.terminal.sendInput("\x1b");
		await tui.flush();
		assert.deepStrictEqual(boxes(), []);
		assert.strictEqual(tui.screen()[1], "");
		tui.stop();
	});

	it("shows the search labels the app gives, and lays out and clicks them by the columns they take", async () => {
		let labels: Partial<ScreenLabels> = {
			searchPlaceholder: "在对话中查找",
			searchNoMatches: "没有匹配",
			searchPrevious: "上一个",
			searchNext: "下一个",
		};
		const mounted = new Mounted();
		// Rows 1 to 3 show the search box.
		mounted.box.style.paddingTop = 4;
		mounted.box.append(new TextBlock("needle one"), new TextBlock("needle two"));
		const tui = new TestTui(80, 8, { labels: () => labels });
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(mounted, { primary: true, scrollbar: "hidden" }));
		await tui.draw();
		const box = () => tui.screen().slice(1, 4).map((line) => line.trim());
		const clickLastColumnOf = async (text: string) => {
			const line = tui.screen()[3] ?? "";
			assert.ok(line.includes(text), line);
			await click(tui, visibleWidth(line.slice(0, line.indexOf(text) + text.length)) - 1, 3);
		};

		tui.host.openSearch();
		await tui.flush();
		assert.deepStrictEqual(box(), [
			`┌${"─".repeat(30)}┐`,
			`│ 在对话中查找${" ".repeat(17)}│`,
			`└${"─".repeat(8)} ↑ 上一个 · ↓ 下一个 ─┘`,
		]);
		tui.terminal.sendInput("zz");
		await tui.flush();
		assert.strictEqual(box()[1], `│ zz${" ".repeat(17)} 没有匹配 │`);

		tui.host.openSearch("needle");
		await tui.flush();
		assert.match(box()[1] ?? "", / 1\/2 │$/);
		await clickLastColumnOf("下一个");
		assert.match(box()[1] ?? "", / 2\/2 │$/);
		await clickLastColumnOf(" ·");
		assert.match(box()[1] ?? "", / 2\/2 │$/);
		await clickLastColumnOf("上一个");
		assert.match(box()[1] ?? "", / 1\/2 │$/);

		await tui.resize(26, 8);
		assert.strictEqual(box()[2], "└ ↑ 上一个 · ↓ 下一个 ─┘");
		await tui.resize(25, 8);
		assert.strictEqual(box()[2], `└${"─".repeat(15)} ↑ ↓ ─┘`);
		await clickLastColumnOf("↓");
		assert.match(box()[1] ?? "", / 2\/2 │$/);

		await tui.resize(80, 8);
		tui.terminal.sendInput("\x1b");
		labels = { searchPlaceholder: "Rechercher", searchNext: "Suivant" };
		tui.host.openSearch();
		await tui.flush();
		assert.match(box()[1] ?? "", /^│ Rechercher +│$/);
		assert.match(box()[2] ?? "", /^└─+ ↑ Previous · ↓ Suivant ─┘$/);
		tui.stop();
	});

	it("keeps the search in the overlay stack, and shows no other overlay over it", async () => {
		const mounted = new Mounted();
		mounted.box.append(new TextBlock("alpha needle"));
		const tui = new TestTui(80, 8);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(mounted, { primary: true, scrollbar: "hidden" }));
		await tui.draw();
		tui.terminal.sendInput("\x06");
		await tui.flush();
		const search = tui.host.getFocusedComponent();
		assert.ok(tui.host.hasOverlayEntries);
		assert.deepStrictEqual(tui.screen()[1], `${" ".repeat(47)}┌${"─".repeat(30)}┐`);

		assert.throws(
			() => tui.host.showOverlay(new Lines("prompt"), { anchor: "bottom-left" }),
			/TuiDomScreen draws no overlays/,
		);
		assert.strictEqual(tui.host.getFocusedComponent(), search);
		tui.terminal.sendInput("needle");
		await tui.flush();
		assert.match(tui.screen()[2] ?? "", /│ needle +1\/1 │$/);

		tui.terminal.sendInput("\x1b");
		await tui.flush();
		assert.strictEqual(tui.host.hasOverlayEntries, false);
		tui.stop();
	});

	it("stacks dialogs and popovers shown after the search box over it, and restores focus to search when a modal dialog closes", async () => {
		const mounted = new Mounted();
		mounted.box.append(new TextBlock("needle one"), new TextBlock("needle two"));
		const tui = new TestTui(80, 12);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(mounted, { primary: true, scrollbar: "hidden" }));
		await tui.draw();
		tui.host.openSearch("needle");
		await tui.flush();
		const box = () => tui.screen().slice(1, 4).map((line) => line.slice(47));
		const shown = box();
		assert.match(shown[1] ?? "", / 1\/2 │$/);
		const searchInput = tui.document.activeElement;
		assert.ok(searchInput instanceof Input);

		const dialog = new Dialog();
		Object.assign(dialog.style, { width: 76, height: 10 });
		dialog.append(new TextBlock("dialog"));
		mounted.box.append(dialog);
		dialog.showModal();
		await tui.flush();
		assert.strictEqual(tui.document.activeElement, dialog);
		assert.notDeepStrictEqual(box(), shown);

		const nextCol = 47 + (shown[2] ?? "").indexOf("↓ Next");
		await click(tui, nextCol, 3);
		dialog.close();
		await tui.flush();
		assert.strictEqual(tui.document.activeElement, searchInput);
		assert.match(box()[1] ?? "", / 1\/2 │$/);

		const popover = new Popover();
		Object.assign(popover.style, { top: 0, right: 0, width: 50, height: 6 });
		popover.append(new TextBlock("popover"));
		mounted.box.append(popover);
		popover.show();
		await tui.flush();
		assert.notDeepStrictEqual(box(), shown);

		tui.host.openSearch();
		await tui.flush();
		assert.deepStrictEqual(box(), shown);
		await click(tui, nextCol, 3);
		assert.match(box()[1] ?? "", / 2\/2 │$/);
		tui.stop();
	});

	it("opens search via openSearch and Ctrl+F before the first frame, after setLayoutRoot, and after requestRender(true)", async () => {
		const mounted = new Mounted();
		mounted.box.append(new TextBlock("needle one"), new TextBlock("needle two"));
		const tui = new TestTui(80, 12);
		tui.host.setLayoutRoot(new ScrollView(mounted, { primary: true, scrollbar: "hidden" }));

		tui.host.openSearch("needle");
		assert.strictEqual(tui.host.hasOverlay(), false);

		tui.host.start();
		try {
			const writesBeforeRelease = tui.writes.length;
			tui.terminal.sendInput("\x1b[102;5:3u");
			assert.strictEqual(tui.writes.length, writesBeforeRelease);
			assert.strictEqual(tui.host.hasOverlay(), false);

			tui.host.openSearch("needle");
			assert.strictEqual(tui.host.hasOverlay(), true);
			await tui.flush();
			assert.match(tui.screen().join("\n"), /needle.*1\/2/);

			tui.terminal.sendInput("\x1b[102;5:3u");
			assert.strictEqual(tui.host.hasOverlay(), true);

			tui.terminal.sendInput("\x1b");
			await tui.flush();
			assert.strictEqual(tui.host.hasOverlay(), false);

			tui.host.requestRender(true);
			tui.terminal.sendInput("\x06");
			assert.strictEqual(tui.host.hasOverlay(), true);
			await tui.flush();
			assert.ok(tui.document.activeElement instanceof Input);

			tui.terminal.sendInput("\x1b");
			await tui.flush();
			assert.strictEqual(tui.host.hasOverlay(), false);

			const takeoverInputs: string[] = [];
			const takeover: Component = {
				render: () => ["takeover"],
				invalidate: () => {},
				handleInput: (data) => {
					takeoverInputs.push(data);
				},
			};
			tui.host.setLayoutRoot(takeover);
			tui.host.setFocus(takeover);
			tui.host.openSearch("needle");
			assert.strictEqual(tui.host.hasOverlay(), false);
			tui.terminal.sendInput("\x06");
			assert.strictEqual(tui.host.hasOverlay(), false);
			assert.deepStrictEqual(takeoverInputs, ["\x06"]);

			const replacement = new Mounted();
			replacement.box.append(new TextBlock("gamma match"));
			tui.host.setLayoutRoot(new ScrollView(replacement, { primary: true, scrollbar: "hidden" }));
			tui.host.openSearch("gamma");
			assert.strictEqual(tui.host.hasOverlay(), true);
			await tui.flush();
			assert.match(tui.screen().join("\n"), /gamma.*1\/1/);
		} finally {
			tui.stop();
		}

		tui.host.openSearch("needle");
		assert.strictEqual(tui.host.hasOverlay(), false);
	});

	it("keeps search inert when a modal dialog is open or opens during search layout", async () => {
		const mounted = new Mounted();
		mounted.box.append(new TextBlock("needle one"), new TextBlock("needle two"));
		const dialog = new Dialog();
		Object.assign(dialog.style, { width: 40, height: 6 });
		dialog.append(new TextBlock("modal"));
		mounted.box.append(dialog);

		const tui = new TestTui(80, 12);
		tui.host.setLayoutRoot(new ScrollView(mounted, { primary: true, scrollbar: "hidden" }));
		let openModalInEffect = false;
		tui.host.addLayoutEffect(() => {
			if (!openModalInEffect) return;
			openModalInEffect = false;
			dialog.showModal();
		});
		tui.host.start();
		try {
			openModalInEffect = true;
			tui.host.openSearch("needle");
			assert.strictEqual(tui.host.hasOverlay(), false);
			assert.strictEqual(tui.document.activeElement, dialog);

			tui.host.requestRender(true);
			tui.host.openSearch("needle");
			tui.terminal.sendInput("\x06");
			assert.strictEqual(tui.host.hasOverlay(), false);
			assert.strictEqual(tui.document.activeElement, dialog);

			dialog.close();
			await tui.flush();
			tui.host.openSearch("needle");
			await tui.flush();
			assert.strictEqual(tui.host.hasOverlay(), true);
			assert.ok(tui.document.activeElement instanceof Input);

			openModalInEffect = true;
			tui.host.requestRender(true);
			tui.host.openSearch("two");
			assert.strictEqual(tui.document.activeElement, dialog);
		} finally {
			tui.stop();
		}
	});
});
