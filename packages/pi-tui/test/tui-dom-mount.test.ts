import assert from "node:assert";
import { after, before, describe, it } from "node:test";
import { Box as LegacyBox } from "../src/components/box.ts";
import { ScrollView } from "../src/components/scroll-view.ts";
import { Text } from "../src/components/text.ts";
import { VStack } from "../src/components/v-stack.ts";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { AnsiComponentElement, DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { Box, CellCanvas, type PaintContext } from "../src/dom/element.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import type { Component, TuiMouseEvent, TuiMouseEventResult } from "../src/tui.ts";
import { visibleWidth } from "../src/utils.ts";
import { TestTui } from "./test-tui.ts";

async function click(tui: TestTui, x: number, y: number): Promise<void> {
	tui.terminal.sendInput(`\x1b[<0;${x + 1};${y + 1}M`);
	tui.terminal.sendInput(`\x1b[<0;${x + 1};${y + 1}m`);
	await tui.flush();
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
	private readonly text: readonly string[];

	constructor(...text: string[]) {
		this.text = text;
	}

	[DOM_ELEMENT](): Box {
		return this.box;
	}

	render(): readonly string[] {
		return this.text;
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
		assert.strictEqual(mounted.box.parent, null);
		assert.strictEqual(mounted.box.isConnected, false);
		assert.deepStrictEqual(canvas.getBoundingClientRect(), EMPTY);

		holder.addChild(mounted);
		assert.deepStrictEqual(await tui.draw(), [" native", "", "", "after", ""]);
		holder.removeChild(mounted);
		tui.document.root.append(mounted.box);
		assert.deepStrictEqual(await tui.draw(), ["", "", "", "after", "native"]);
		assert.strictEqual(mounted.box.parent, tui.document.root);
		assert.deepStrictEqual(mounted.box.getBoundingClientRect(), { x: 0, y: 4, width: 20, height: 1 });

		mounted.box.remove();
		holder.addChild(mounted);
		assert.deepStrictEqual(await tui.draw(), [" native", "", "", "after", ""]);
		root.removeChild(holder);
		assert.deepStrictEqual(await tui.draw(), ["after", "", "", "", ""]);
		assert.strictEqual(mounted.box.parent, null);
		assert.strictEqual(mounted.box.isConnected, false);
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
});
