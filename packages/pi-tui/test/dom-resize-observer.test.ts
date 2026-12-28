import assert from "node:assert";
import { describe, it } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { VStack } from "../src/components/v-stack.ts";
import { DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, renderElementToAnsiLines, TuiDocument } from "../src/dom/document.ts";
import { Box, type Element, type Rect, ScrollView } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { ResizeObserver, type ResizeObserverEntry } from "../src/dom/resize-observer.ts";
import { Span, TextBlock } from "../src/dom/text.ts";
import { TestTui } from "./test-tui.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as (options: { execution: "async" }) => Promise<void>;

function createDocument(columns = 20, rows = 10) {
	let renders = 0;
	const document = new TuiDocument({ requestRender: () => renders++ });
	const frame = (): CellBuffer => {
		layoutDocument(document, columns, rows);
		const buffer = new CellBuffer(columns, rows);
		paintDocument(document, buffer);
		return buffer;
	};
	return { document, frame, renders: () => renders };
}

function size({ width, height }: Rect): string {
	return `${width}x${height}`;
}

function recorder(names: Map<Element, string>) {
	const calls: string[][] = [];
	const observer = new ResizeObserver((entries) => {
		calls.push(entries.map(({ target, contentRect }) => `${names.get(target)} ${size(contentRect)}`));
	});
	return { observer, calls };
}

async function collected(ref: WeakRef<object>): Promise<boolean> {
	await gc({ execution: "async" });
	return ref.deref() === undefined;
}

describe("ResizeObserver", () => {
	it("reports each element once it is laid out, by its content box, in the order it was observed", () => {
		const { document, frame } = createDocument();
		const box = new Box();
		Object.assign(box.style, { width: 12, height: 8, borderStyle: "solid", paddingLeft: 1, paddingTop: 2 });
		const block = new TextBlock("hello");
		box.append(block);
		document.root.append(box);
		const seen: ResizeObserverEntry[][] = [];
		const observer = new ResizeObserver(function (this: unknown, entries, self) {
			assert.strictEqual(this, observer);
			assert.strictEqual(self, observer);
			seen.push(entries);
		});
		observer.observe(block);
		observer.observe(box);
		frame();
		assert.deepStrictEqual(
			seen.map((entries) => entries.map(({ target, contentRect }) => [target, contentRect])),
			[
				[
					[block, { x: 0, y: 0, width: 9, height: 1 }],
					[box, { x: 1, y: 2, width: 9, height: 4 }],
				],
			],
		);
		assert.ok(Object.isFrozen(seen[0]![0]!.contentRect));
	});

	it("reports an element again only when its size changes, not when it moves or its text changes alone", () => {
		const { document, frame } = createDocument();
		const block = new TextBlock("one");
		document.root.append(block);
		const { observer, calls } = recorder(new Map([[block, "block"]]));
		observer.observe(block);
		frame();
		frame();
		block.textContent = "two";
		document.root.style.paddingTop = 3;
		frame();
		assert.deepStrictEqual(calls, [["block 20x1"]]);
		block.textContent = "a\nb";
		frame();
		assert.deepStrictEqual(calls, [["block 20x1"], ["block 20x2"]]);
	});

	it("reports 0 by 0 while an element is hidden or out of its document, and its size once it shows again", () => {
		const { document, frame } = createDocument();
		const block = new TextBlock("x");
		block.hidden = true;
		document.root.append(block);
		const { observer, calls } = recorder(new Map([[block, "block"]]));
		observer.observe(block);
		frame();
		block.hidden = false;
		frame();
		block.remove();
		frame();
		document.root.append(block);
		frame();
		assert.deepStrictEqual(calls, [["block 0x0"], ["block 20x1"], ["block 0x0"], ["block 20x1"]]);
	});

	it("reports the observed elements of a subtree that leaves the document or comes into it", () => {
		const { document, frame } = createDocument();
		const outer = new Box();
		const inner = new Box();
		const block = new TextBlock("x");
		inner.append(block);
		outer.append(inner);
		document.root.append(outer);
		const { observer, calls } = recorder(new Map([[block, "block"]]));
		observer.observe(block);
		frame();
		outer.remove();
		frame();
		document.root.append(outer);
		frame();
		const holder = new Box();
		holder.style.width = 5;
		holder.append(outer);
		document.root.replaceChildren(holder);
		frame();
		assert.deepStrictEqual(calls, [["block 20x1"], ["block 0x0"], ["block 20x1"], ["block 5x1"]]);
	});

	it("reports an element observed out of every document once a document lays it out", () => {
		const { document, frame } = createDocument();
		const block = new TextBlock("x");
		const { observer, calls } = recorder(new Map([[block, "block"]]));
		observer.observe(block);
		frame();
		assert.deepStrictEqual(calls, []);
		document.root.append(block);
		frame();
		assert.deepStrictEqual(calls, [["block 20x1"]]);
	});

	it("does nothing when observing an element again, and starts over after unobserve() or disconnect()", () => {
		const { document, frame } = createDocument();
		const block = new TextBlock("x");
		document.root.append(block);
		const { observer, calls } = recorder(new Map([[block, "block"]]));
		observer.observe(block);
		frame();
		observer.observe(block);
		frame();
		assert.strictEqual(calls.length, 1);
		observer.unobserve(block);
		block.textContent = "a\nb";
		frame();
		assert.strictEqual(calls.length, 1);
		observer.observe(block);
		frame();
		observer.disconnect();
		block.textContent = "a";
		frame();
		observer.observe(block);
		frame();
		assert.deepStrictEqual(calls, [["block 20x1"], ["block 20x2"], ["block 20x1"]]);
	});

	it("calls the observers in the order they were made", () => {
		const { document, frame } = createDocument();
		const block = new TextBlock("x");
		document.root.append(block);
		const order: string[] = [];
		const first = new ResizeObserver(() => order.push("first"));
		const second = new ResizeObserver(() => order.push("second"));
		second.observe(block);
		first.observe(block);
		frame();
		assert.deepStrictEqual(order, ["first", "second"]);
	});

	it("measures a ScrollView without the column and the row it keeps for scroll bars, and a Span as 0 by 0", () => {
		const { document, frame } = createDocument(10, 5);
		const view = new ScrollView();
		Object.assign(view.style, { height: 4, overflowX: "auto", scrollbarGutter: "stable" });
		const wide = new TextBlock("x".repeat(30));
		wide.style.textWrap = "nowrap";
		view.append(wide);
		const span = new Span("s");
		const block = new TextBlock();
		block.append(span);
		document.root.append(view, block);
		const { observer, calls } = recorder(
			new Map<Element, string>([
				[view, "view"],
				[span, "span"],
			]),
		);
		observer.observe(view);
		observer.observe(span);
		frame();
		assert.deepStrictEqual(calls, [["view 9x3", "span 0x0"]]);
		span.textContent = "longer";
		frame();
		assert.strictEqual(calls.length, 1);
	});

	it("reports nothing for a layout of an element on its own", () => {
		const { document, frame } = createDocument();
		const block = new TextBlock("some words that wrap");
		document.root.append(block);
		const { observer, calls } = recorder(new Map([[block, "block"]]));
		observer.observe(block);
		frame();
		assert.strictEqual(renderElementToAnsiLines(block, 5).length > 1, true);
		frame();
		assert.deepStrictEqual(calls, [["block 20x1"]]);
	});

	it("lays out and paints what the callbacks change in the same frame, without asking for another", () => {
		const { document, frame, renders } = createDocument(10, 3);
		const block = new TextBlock("x");
		const label = new TextBlock("");
		document.root.append(block, label);
		const observer = new ResizeObserver(([entry]) => {
			label.textContent = `rows ${entry!.contentRect.height}`;
		});
		observer.observe(block);
		const before = renders();
		const buffer = frame();
		assert.strictEqual(buffer.rowText(1), "rows 1    ");
		assert.strictEqual(renders(), before);
	});

	it("reports in the same frame what a callback resizes deeper in the tree, and leaves the rest to the next frame", () => {
		const { document, frame, renders } = createDocument(10, 8);
		const outer = new Box();
		Object.assign(outer.style, { width: 8, height: 4 });
		const inner = new TextBlock("a");
		inner.style.width = 3;
		outer.append(inner);
		document.root.append(outer);
		const calls: string[] = [];
		let outerChanges: (() => void) | undefined;
		let innerChanges: (() => void) | undefined;
		const onOuter = new ResizeObserver(([entry]) => {
			calls.push(`outer ${size(entry!.contentRect)}`);
			outerChanges?.();
			outerChanges = undefined;
		});
		const onInner = new ResizeObserver(([entry]) => {
			calls.push(`inner ${size(entry!.contentRect)}`);
			innerChanges?.();
			innerChanges = undefined;
		});
		onOuter.observe(outer);
		onInner.observe(inner);
		frame();
		assert.deepStrictEqual(calls.splice(0), ["outer 8x4", "inner 3x1"]);

		outer.style.width = 6;
		outerChanges = () => {
			inner.textContent = "a\nb";
		};
		let before = renders();
		frame();
		assert.deepStrictEqual(calls.splice(0), ["outer 6x4", "inner 3x2"]);
		assert.strictEqual(renders(), before);

		inner.textContent = "a\nb\nc";
		innerChanges = () => {
			outer.style.height = 5;
		};
		before = renders();
		frame();
		assert.deepStrictEqual(calls.splice(0), ["inner 3x3"]);
		assert.strictEqual(renders(), before + 1);
		frame();
		assert.deepStrictEqual(calls.splice(0), ["outer 6x5"]);
	});

	it("goes on with the other callbacks and the frame when a callback throws, and throws the first error again later", (t) => {
		const queued: (() => void)[] = [];
		t.mock.method(globalThis, "queueMicrotask", (callback: () => void) => {
			queued.push(callback);
		});
		const { document, frame } = createDocument(10, 4);
		const block = new TextBlock("x");
		const label = new TextBlock("");
		document.root.append(block, label);
		const failing = new ResizeObserver(() => {
			throw new Error("first failure");
		});
		const alsoFailing = new ResizeObserver(() => {
			throw new Error("second failure");
		});
		const working = new ResizeObserver(() => {
			label.textContent = "told";
		});
		failing.observe(block);
		alsoFailing.observe(block);
		working.observe(block);
		const buffer = frame();
		assert.strictEqual(buffer.rowText(1), "told      ");
		assert.strictEqual(queued.length, 1);
		assert.throws(() => queued[0]!(), /first failure/);
		block.textContent = "a\nb";
		frame();
		assert.strictEqual(queued.length, 2);
	});

	it("lets an observed element that left the document be collected while the observer lives on", async () => {
		const { document, frame } = createDocument();
		const observer = new ResizeObserver(() => {});
		let shown: Box | undefined = new Box();
		let removedUnseen: Box | undefined = new Box();
		document.root.append(shown, removedUnseen);
		observer.observe(shown);
		observer.observe(removedUnseen);
		frame();
		const shownRef = new WeakRef(shown);
		const unseenRef = new WeakRef(removedUnseen);
		shown.remove();
		frame();
		removedUnseen.remove();
		shown = undefined;
		removedUnseen = undefined;
		assert.strictEqual(await collected(shownRef), true);
		assert.strictEqual(await collected(unseenRef), true);
		observer.disconnect();
	});

	it("lets a disconnected observer and its callback be collected while the element it observed stays", async () => {
		const { document, frame } = createDocument();
		const block = new TextBlock("x");
		document.root.append(block);
		let callback: (() => void) | undefined = () => {};
		let observer: ResizeObserver | undefined = new ResizeObserver(callback);
		observer.observe(block);
		frame();
		const observerRef = new WeakRef(observer);
		const callbackRef = new WeakRef(callback);
		observer.disconnect();
		observer = undefined;
		callback = undefined;
		frame();
		assert.strictEqual(await collected(observerRef), true);
		assert.strictEqual(await collected(callbackRef), true);
		assert.strictEqual(block.isConnected, true);
	});

	it("reports only the observed element that changed among thousands", () => {
		const { document, frame } = createDocument(20, 10);
		const list = new Box();
		list.style.flexShrink = 0;
		const blocks = Array.from({ length: 3000 }, (_, index) => new TextBlock(`item ${index}`));
		list.append(...blocks);
		document.root.append(list);
		const names = new Map<Element, string>(blocks.map((block, index) => [block, `item ${index}`]));
		const { observer, calls } = recorder(names);
		for (const block of blocks) observer.observe(block);
		frame();
		assert.strictEqual(calls[0]!.length, 3000);
		assert.ok(calls[0]!.every((call) => call.endsWith(" 20x1")));
		blocks[1234]!.textContent = "two\nrows";
		frame();
		assert.deepStrictEqual(calls.slice(1), [["item 1234 20x2"]]);
	});

	it("reports the elements of a component that a legacy layout stops showing and shows again elsewhere", async () => {
		const block = new TextBlock("x");
		const mounted = new Box();
		mounted.append(block);
		const component: DomComponent = {
			[DOM_ELEMENT]: () => mounted,
			render: () => [],
			invalidate: () => {},
		};
		const first = new VStack([]);
		const second = new VStack([{ component, basis: 1 }]);
		const tui = new TestTui(10, 3);
		await tui.start();
		const sizes: string[] = [];
		const observer = new ResizeObserver(([entry]) => sizes.push(size(entry!.contentRect)));
		observer.observe(block);
		tui.host.setLayoutRoot(
			new VStack([
				{ component: first, basis: 1 },
				{ component: second, basis: 1 },
			]),
		);
		assert.deepStrictEqual(await tui.draw(), ["", "x", ""]);
		second.removeChild(component);
		assert.deepStrictEqual(await tui.draw(), ["", "", ""]);
		first.addChild(component, { basis: 1 });
		assert.deepStrictEqual(await tui.draw(), ["x", "", ""]);
		assert.deepStrictEqual(sizes, ["10x1", "0x0", "10x1"]);
		tui.stop();
	});

	it("reports 0 by 0 the elements a TuiDomScreen takes out of its document as it stops, and their size on the next screen", async () => {
		const block = new TextBlock("x");
		const mounted = new Box();
		mounted.append(block);
		const component: DomComponent = {
			[DOM_ELEMENT]: () => mounted,
			render: () => [],
			invalidate: () => {},
		};
		const sizes: string[] = [];
		const observer = new ResizeObserver(([entry]) => sizes.push(size(entry!.contentRect)));
		observer.observe(block);
		const first = new TestTui(10, 3);
		await first.start();
		first.host.setLayoutRoot(new VStack([{ component, basis: 1 }]));
		assert.deepStrictEqual(await first.draw(), ["x", "", ""]);
		first.stop();
		assert.deepStrictEqual(sizes, ["10x1", "0x0"]);
		const second = new TestTui(10, 3);
		await second.start();
		second.host.setLayoutRoot(new VStack([{ component, basis: 1 }]));
		assert.deepStrictEqual(await second.draw(), ["x", "", ""]);
		assert.deepStrictEqual(sizes, ["10x1", "0x0", "10x1"]);
		second.stop();
	});

	it("paints in the frame of a TuiDomScreen what a callback changes, without asking the screen for another", async () => {
		const tui = new TestTui(20, 3);
		const block = new TextBlock("x");
		const label = new TextBlock("");
		tui.document.root.append(block, label);
		await tui.start();
		let requests = 0;
		const requestRender = tui.host.requestRender.bind(tui.host);
		tui.host.requestRender = (force?: boolean) => {
			requests++;
			requestRender(force);
		};
		const observer = new ResizeObserver(([entry]) => {
			label.textContent = `width ${entry!.contentRect.width}`;
		});
		observer.observe(block);
		requests = 0;
		assert.deepStrictEqual((await tui.draw()).slice(0, 2), ["x", "width 20"]);
		assert.strictEqual(requests, 0);
		tui.stop();
	});
});
