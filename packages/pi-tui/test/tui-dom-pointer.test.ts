import assert from "node:assert";
import { after, before, describe, it, type TestContext } from "node:test";
import { rgbColor } from "../src/colors.ts";
import { ScrollView as LegacyScrollView } from "../src/components/scroll-view.ts";
import { VStack } from "../src/components/v-stack.ts";
import { AnsiComponentElement, DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { Theme } from "../src/dom/color.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { setTerminalColors } from "../src/dom/document.ts";
import { Box, type Element, ScrollView } from "../src/dom/element.ts";
import type { TuiPointerEvent, TuiWheelEvent } from "../src/dom/events.ts";
import { Popover } from "../src/dom/popover.ts";
import { Span, TextBlock } from "../src/dom/text.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import type { Component, TuiMouseEvent, TuiMouseEventResult } from "../src/tui.ts";
import type { TuiDomScreenOptions } from "../src/tui-dom-screen.ts";
import { withoutScrollbars } from "./dom-scroll-bars.ts";
import { TestTui } from "./test-tui.ts";

type Cell = readonly [x: number, y: number];

const press = ([x, y]: Cell) => `\x1b[<0;${x + 1};${y + 1}M`;
const drag = ([x, y]: Cell) => `\x1b[<32;${x + 1};${y + 1}M`;
const move = ([x, y]: Cell) => `\x1b[<35;${x + 1};${y + 1}M`;
const release = ([x, y]: Cell) => `\x1b[<0;${x + 1};${y + 1}m`;
const wheel = (direction: "up" | "down", [x, y]: Cell) => `\x1b[<${direction === "up" ? 64 : 65};${x + 1};${y + 1}M`;
/** A wheel report with SGR button code `button`: 64 up, 65 down, 66 left and 67 right, plus 4 with Shift held. */
const turn = (button: number, [x, y]: Cell) => `\x1b[<${button};${x + 1};${y + 1}M`;

const POINTER_EVENTS = ["pointerdown", "pointermove", "pointerup", "click", "wheel"] as const;
type PointerEventType = (typeof POINTER_EVENTS)[number];

function mounted(root: Box): DomComponent {
	return { [DOM_ELEMENT]: () => root, render: () => [], invalidate: () => {} };
}

function block(text: string): TextBlock {
	return new TextBlock(text);
}

function line(...content: (string | Span)[]): TextBlock {
	const text = block("");
	text.append(...content);
	return text;
}

function link(url: string, ...content: (string | Span)[]): Span {
	const span = new Span();
	span.href = url;
	span.append(...content);
	return span;
}

function row(...children: Element[]): Box {
	const box = new Box();
	box.style.flexDirection = "row";
	box.append(...children);
	return box;
}

function column(...children: Element[]): Box {
	const box = new Box();
	box.append(...children);
	return box;
}

function lines(count: number, name = "line"): TextBlock[] {
	return Array.from({ length: count }, (_, index) => block(`${name} ${index}`));
}

/** A row that scrolls only sideways, over `width` columns of text, as a wide diagram's viewport does. */
function strip(width: number): ScrollView {
	const view = new ScrollView();
	Object.assign(view.style, { height: 1, overflowX: "auto", overflowY: "hidden" });
	withoutScrollbars(view);
	const text = block("s".repeat(width));
	text.style.width = width;
	view.append(text);
	return view;
}

/** A view `height` rows tall down which `count` items scroll, with a scroll bar down its side. */
function list(count: number, height: number): ScrollView {
	const view = new ScrollView();
	view.style.height = height;
	view.append(...lines(count, "item"));
	return view;
}

/** The content of a primary legacy scroll view, as the transcript is. */
function page(content: Box): Component {
	return new LegacyScrollView(mounted(content), { primary: true, scrollbar: "hidden" });
}

/** Lets the times the screen reads go on by hand, so that runs of wheel reports start and end where a test says. */
function clock(t: TestContext): { tick(ms: number): void } {
	let now = 1000;
	t.mock.method(performance, "now", () => now);
	return {
		tick(ms: number) {
			now += ms;
		},
	};
}

/** A component that is not an element tree, which records the mouse events it gets in its own coordinates. */
class Legacy implements Component {
	readonly mouse: string[] = [];
	private readonly lines: readonly string[];
	private readonly result: (event: TuiMouseEvent) => TuiMouseEventResult | undefined;

	constructor(lines: readonly string[], result: (event: TuiMouseEvent) => TuiMouseEventResult | undefined) {
		this.lines = lines;
		this.result = result;
	}

	render(): readonly string[] {
		return this.lines;
	}

	invalidate(): void {}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		this.mouse.push(`${event.type} ${event.x},${event.y}${event.clickCount === undefined ? "" : ` ${event.clickCount}`}`);
		return this.result(event);
	}
}

class Screen {
	readonly tui: TestTui;
	readonly opened: string[] = [];
	readonly copied: string[] = [];

	constructor(columns: number, rows: number, options: TuiDomScreenOptions = {}) {
		this.tui = new TestTui(columns, rows, {
			openUrl: (url) => this.opened.push(url),
			copySelection: async (text) => {
				this.copied.push(text);
				return true;
			},
			wheelScrollLines: 1,
			...options,
		});
	}

	get root(): Box {
		return this.tui.document.root;
	}

	async show(root: Component): Promise<string[]> {
		this.tui.host.setLayoutRoot(root);
		await this.tui.start();
		return this.tui.draw();
	}

	async input(...sequences: string[]): Promise<string[]> {
		for (const data of sequences) this.tui.terminal.sendInput(data);
		return this.tui.draw();
	}

	async click(cell: Cell, times = 1): Promise<void> {
		for (let count = 0; count < times; count++) await this.input(press(cell), release(cell));
	}

	locate(text: string): Cell {
		const screen = this.tui.screen();
		const y = screen.findIndex((line) => line.includes(text));
		assert.ok(y >= 0, `"${text}" is not on screen:\n${screen.join("\n")}`);
		return [screen[y]!.indexOf(text), y];
	}

	stop(): void {
		this.tui.stop();
	}
}

/** Records each pointer event as `<where> <type> <target> <x>,<y>`, naming targets by the map. */
function record(
	events: string[],
	where: string,
	element: Element,
	names: ReadonlyMap<Element, string>,
	options: { readonly capture?: boolean; readonly types?: readonly PointerEventType[] } = {},
): void {
	for (const type of options.types ?? POINTER_EVENTS) {
		element.addEventListener(
			type,
			(event: TuiPointerEvent | TuiWheelEvent) => {
				const target = names.get(event.target as Element) ?? "other";
				const { deltaX = 0, deltaY = 0 } = event as Partial<TuiWheelEvent>;
				const extra =
					event.type === "click"
						? ` ${event.detail}`
						: event.type === "wheel"
							? ` ${deltaX === 0 ? "" : `${deltaX},`}${deltaY}`
							: "";
				events.push(`${where} ${event.type} ${target} ${event.x},${event.y}${extra}`);
			},
			{ capture: options.capture === true },
		);
	}
}

function cancel(element: Element, type: PointerEventType): () => void {
	const listener = (event: TuiPointerEvent | TuiWheelEvent) => event.preventDefault();
	element.addEventListener(type, listener, { capture: true });
	return () => element.removeEventListener(type, listener, { capture: true });
}

function hovers(element: Element): string[] {
	const log: string[] = [];
	element.addEventListener("pointerenter", () => log.push("enter"));
	element.addEventListener("pointerleave", () => log.push("leave"));
	return log;
}

describe("TuiDomScreen pointer events outside the top layer", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("sends pointerdown, pointermove, pointerup, click and wheel to the element under the pointer, from the root's capture listeners down and back up", async () => {
		const screen = new Screen(20, 4);
		const button = block("button");
		const box = row(button);
		const names = new Map<Element, string>([[button, "button"]]);
		const events: string[] = [];
		try {
			await screen.show(new VStack([{ component: mounted(box), basis: 1, shrink: 0 }]));
			record(events, "root", screen.root, names, { capture: true });
			record(events, "box", box, names);
			await screen.input(press([1, 0]), drag([2, 0]), release([2, 0]), move([3, 0]), wheel("down", [3, 0]));
			assert.deepStrictEqual(events, [
				"root pointerdown button 1,0",
				"box pointerdown button 1,0",
				"root pointermove button 2,0",
				"box pointermove button 2,0",
				"root pointerup button 2,0",
				"box pointerup button 2,0",
				"root click button 2,0 1",
				"box click button 2,0 1",
				"root pointermove button 3,0",
				"box pointermove button 3,0",
				"root wheel button 3,0 1",
				"box wheel button 3,0 1",
			]);
		} finally {
			screen.stop();
		}
	});

	it("clicks the element the press and the release share, whatever moved in between, and nothing once the pressed element left, in the top layer too", async () => {
		const screen = new Screen(20, 6);
		const left = block("left");
		const right = block("right");
		const pair = row(left, right);
		const below = block("below");
		const item = block("item");
		const popover = new Popover();
		Object.assign(popover.style, { top: 4, left: 10 });
		popover.append(item);
		const content = column(pair, below, popover);
		const names = new Map<Element, string>([
			[left, "left"],
			[right, "right"],
			[pair, "pair"],
			[below, "below"],
			[content, "content"],
			[item, "item"],
		]);
		const clicks: string[] = [];
		try {
			await screen.show(new VStack([{ component: mounted(content), basis: 6, shrink: 0 }]));
			popover.show();
			await screen.tui.draw();
			record(clicks, "root", screen.root, names, { types: ["click"] });

			await screen.click([1, 0]);
			await screen.input(press([1, 0]), drag([5, 0]), release([5, 0]));
			await screen.input(press([1, 0]), drag([1, 1]), drag([1, 0]), release([1, 0]));
			await screen.input(press([1, 0]), drag([1, 1]), release([1, 1]));
			await screen.input(press([11, 4]), drag([1, 1]), release([1, 1]));
			await screen.input(press([1, 1]), drag([11, 4]), release([11, 4]));
			assert.deepStrictEqual(clicks, [
				"root click left 1,0 1",
				"root click pair 5,0 1",
				"root click left 1,0 1",
				"root click content 1,1 1",
				"root click content 1,1 2",
				"root click content 11,4 1",
			]);

			await screen.input(press([1, 0]));
			left.remove();
			await screen.tui.draw();
			await screen.input(release([1, 0]));
			assert.strictEqual(clicks.length, 6);
		} finally {
			screen.stop();
		}
	});

	it("sends the pointer events over the text of a span to the span, and those over the rest of its block to the block, as a browser does with an inline element", async () => {
		const screen = new Screen(10, 3);
		const span = new Span("error text here");
		const text = block("x ");
		text.append(span);
		const names = new Map<Element, string>([
			[span, "span"],
			[text, "text"],
		]);
		const clicks: string[] = [];
		try {
			await screen.show(new VStack([{ component: mounted(column(text)), basis: 3, shrink: 0 }]));
			assert.deepStrictEqual(screen.tui.screen().slice(0, 2), ["x error", "text here"]);
			const hover = hovers(span);
			record(clicks, "root", screen.root, names, { types: ["click"] });

			await screen.input(move([3, 0]), move([8, 0]), move([4, 1]), move([9, 1]));
			assert.deepStrictEqual(hover, ["enter", "leave", "enter", "leave"]);
			for (const cell of [[3, 0], [8, 0], [0, 0], [4, 1], [9, 1]] as const) await screen.click(cell);
			assert.deepStrictEqual(clicks, [
				"root click span 3,0 1",
				"root click text 8,0 1",
				"root click text 0,0 1",
				"root click span 4,1 1",
				"root click text 9,1 1",
			]);
		} finally {
			screen.stop();
		}
	});

	it("sends the pointer events over an element set to pointerEvents none to the element under it, and those over a child set back to auto to the child, as CSS does", async () => {
		const screen = new Screen(20, 4);
		const marker = block("● ");
		Object.assign(marker.style, { width: 2, flexShrink: 0, pointerEvents: "none" });
		const reply = block("reply");
		const line = row(marker, reply);
		const label = block("label");
		label.style.pointerEvents = "auto";
		const faded = column(block("faded"), label);
		faded.style.pointerEvents = "none";
		const content = column(line, faded);
		const names = new Map<Element, string>([
			[marker, "marker"],
			[reply, "reply"],
			[line, "line"],
			[label, "label"],
			[faded, "faded"],
			[content, "content"],
		]);
		const events: string[] = [];
		try {
			await screen.show(new VStack([{ component: mounted(content), basis: 4, shrink: 0 }]));
			assert.deepStrictEqual(screen.tui.screen().slice(0, 3), ["● reply", "faded", "label"]);
			const markerHover = hovers(marker);
			const lineHover = hovers(line);
			record(events, "root", screen.root, names, { types: ["pointerdown", "click", "wheel"] });

			await screen.input(move([0, 0]), move([3, 0]), move([1, 0]), move([4, 0]));
			assert.deepStrictEqual(markerHover, []);
			assert.deepStrictEqual(lineHover, ["enter"]);
			await screen.click([0, 0]);
			await screen.input(wheel("down", [1, 0]));
			await screen.click([1, 1]);
			await screen.click([1, 2]);
			assert.deepStrictEqual(events, [
				"root pointerdown line 0,0",
				"root click line 0,0 1",
				"root wheel line 1,0 1",
				"root pointerdown content 1,1",
				"root click content 1,1 1",
				"root pointerdown label 1,2",
				"root click label 1,2 1",
			]);
		} finally {
			screen.stop();
		}
	});

	it("sends the pointer events over a span set to pointerEvents none to the span or the block around it, and those over a span in it set back to auto to that span", async () => {
		const screen = new Screen(20, 2);
		const bullet = new Span("• ");
		bullet.style.pointerEvents = "none";
		const icon = new Span("+");
		icon.style.pointerEvents = "none";
		const copy = new Span("path ");
		copy.append(icon);
		const shown = new Span("x");
		shown.style.pointerEvents = "auto";
		const faded = new Span(" faded ");
		faded.style.pointerEvents = "none";
		faded.append(shown);
		const text = block("");
		text.append(bullet, copy, faded);
		const names = new Map<Element, string>([
			[bullet, "bullet"],
			[icon, "icon"],
			[copy, "copy"],
			[shown, "shown"],
			[faded, "faded"],
			[text, "text"],
		]);
		const clicks: string[] = [];
		try {
			await screen.show(new VStack([{ component: mounted(column(text)), basis: 2, shrink: 0 }]));
			assert.deepStrictEqual(screen.tui.screen()[0], "• path + faded x");
			const iconHover = hovers(icon);
			const copyHover = hovers(copy);
			record(clicks, "root", screen.root, names, { types: ["click"] });

			await screen.input(move([3, 0]), move([7, 0]), move([0, 0]));
			assert.deepStrictEqual(iconHover, []);
			assert.deepStrictEqual(copyHover, ["enter", "leave"]);
			for (const cell of [[0, 0], [3, 0], [7, 0], [10, 0], [15, 0]] as const) await screen.click(cell);
			assert.deepStrictEqual(clicks, [
				"root click text 0,0 1",
				"root click copy 3,0 1",
				"root click copy 7,0 1",
				"root click text 10,0 1",
				"root click shown 15,0 1",
			]);
		} finally {
			screen.stop();
		}
	});

	it("sends the pointer events over a span set back to auto in a text block set to pointerEvents none to the span, and those over the rest of the block to what is under it, as CSS does", async () => {
		const screen = new Screen(30, 2);
		const span = new Span("auto span");
		span.style.pointerEvents = "auto";
		const text = block("before ");
		text.append(span, " after");
		text.style.pointerEvents = "none";
		const host = column(text);
		const names = new Map<Element, string>([
			[span, "span"],
			[text, "text"],
			[host, "host"],
		]);
		const clicks: string[] = [];
		try {
			await screen.show(new VStack([{ component: mounted(host), basis: 2, shrink: 0 }]));
			assert.deepStrictEqual(screen.tui.screen()[0], "before auto span after");
			const spanHover = hovers(span);
			const textHover = hovers(text);
			record(clicks, "root", screen.root, names, { types: ["click"] });

			await screen.input(move([9, 0]), move([2, 0]), move([12, 0]), move([19, 0]));
			assert.deepStrictEqual(spanHover, ["enter", "leave", "enter", "leave"]);
			assert.deepStrictEqual(textHover, ["enter", "leave", "enter", "leave"]);
			for (const cell of [[9, 0], [2, 0], [19, 0]] as const) await screen.click(cell);
			assert.deepStrictEqual(clicks, ["root click span 9,0 1", "root click host 2,0 1", "root click host 19,0 1"]);
		} finally {
			screen.stop();
		}
	});

	it("sends the pointer over a popover or a dialog set to pointerEvents none to what is under it, as CSS does: the page under a popover, and the root over a modal dialog, whose backdrop takes the pointer as the dialog does", async () => {
		const screen = new Screen(30, 10);
		const under = block("line under the popover");
		const page = column(block("line 0"), under, ...lines(8, "row"));
		const mark = block("✦");
		Object.assign(mark.style, { width: 1, flexShrink: 0, pointerEvents: "none" });
		const item = row(mark, block(" item"));
		const popover = new Popover();
		Object.assign(popover.style, { top: 1, left: 12 });
		popover.append(item);
		const sign = block("$");
		Object.assign(sign.style, { width: 1, flexShrink: 0, pointerEvents: "none" });
		const command = row(sign, block(" command"));
		const choice = block("choice");
		choice.style.pointerEvents = "auto";
		const dialog = new Dialog();
		dialog.append(command, choice);
		const names = new Map<Element, string>([
			[under, "under"],
			[item, "item"],
			[popover, "popover"],
			[command, "command"],
			[choice, "choice"],
			[dialog, "dialog"],
		]);
		const clicks: string[] = [];
		try {
			await screen.show(new VStack([{ component: mounted(column(page, popover, dialog)), basis: 10, shrink: 0 }]));
			names.set(screen.root, "root");
			popover.show();
			await screen.tui.draw();
			record(clicks, "root", screen.root, names, { types: ["click"] });

			await screen.click(screen.locate("✦"));
			const popoverHover = hovers(popover);
			const underHover = hovers(under);
			popover.style.pointerEvents = "none";
			await screen.tui.draw();
			await screen.input(move(screen.locate("item")));
			assert.deepStrictEqual([popoverHover, underHover], [["leave"], ["enter"]]);
			await screen.click(screen.locate("✦"));
			await screen.click(screen.locate("item"));
			popover.close();
			dialog.showModal();
			await screen.tui.draw();
			const at = screen.locate("$");
			await screen.click(at);
			await screen.click([0, 9]);
			dialog.style.pointerEvents = "none";
			await screen.tui.draw();
			await screen.click(at);
			await screen.click([0, 9]);
			const [x, y] = screen.locate("choice");
			await screen.click([x, y]);
			assert.deepStrictEqual(clicks, [
				"root click item 12,1 1",
				"root click under 12,1 1",
				"root click under 14,1 1",
				`root click command ${at[0]},${at[1]} 1`,
				"root click dialog 0,9 1",
				`root click root ${at[0]},${at[1]} 1`,
				"root click root 0,9 1",
				`root click choice ${x},${y} 1`,
			]);
		} finally {
			screen.stop();
		}
	});

	it("closes a popover or a dialog set to pointerEvents none that closes on a click outside it on a click that goes through it, as Chrome light dismisses one, and keeps it open on a click on a child set back to auto", async () => {
		const screen = new Screen(30, 10);
		const item = block("popover item");
		const popover = new Popover();
		Object.assign(popover.style, { top: 1, left: 12, pointerEvents: "none" });
		popover.closeOnOutsideClick = true;
		popover.append(item);
		const choice = block("choice");
		choice.style.pointerEvents = "auto";
		const dialog = new Dialog();
		dialog.style.pointerEvents = "none";
		dialog.closeOnOutsideClick = true;
		dialog.append(block("dialog text"), choice);
		try {
			await screen.show(new VStack([{ component: mounted(column(...lines(10), popover, dialog)), basis: 10, shrink: 0 }]));
			popover.show();
			await screen.tui.draw();
			await screen.click(screen.locate("item"));
			assert.strictEqual(popover.open, false);
			item.style.pointerEvents = "auto";
			popover.show();
			await screen.tui.draw();
			await screen.click(screen.locate("item"));
			assert.strictEqual(popover.open, true);
			popover.close();

			dialog.showModal();
			await screen.tui.draw();
			await screen.click(screen.locate("choice"));
			assert.strictEqual(dialog.open, true);
			await screen.click(screen.locate("dialog text"));
			assert.strictEqual(dialog.open, false);
		} finally {
			screen.stop();
		}
	});

	it("opens the link around the element a click goes to, as Chrome follows it: under a popover set to pointerEvents none, and around a span set to none or back to auto, but not a link set to none", async () => {
		const screen = new Screen(40, 6);
		const none = link("https://example.com/none", "none link");
		none.style.pointerEvents = "none";
		const icon = new Span("+");
		icon.style.pointerEvents = "none";
		const auto = new Span("auto");
		auto.style.pointerEvents = "auto";
		const holder = link("https://example.com/auto", "none ", auto);
		holder.style.pointerEvents = "none";
		const popover = new Popover();
		Object.assign(popover.style, { top: 0, left: 5, pointerEvents: "none" });
		popover.closeOnOutsideClick = true;
		popover.append(block("popover"));
		try {
			await screen.show(
				page(
					column(
						line("page ", link("https://example.com/under", "the link under")),
						line("row ", none, " after"),
						line("row ", link("https://example.com/icon", "icon ", icon)),
						line("row ", holder, " end"),
						popover,
					),
				),
			);
			popover.show();
			assert.deepStrictEqual((await screen.tui.draw()).slice(0, 4), [
				"page popoverk under",
				"row none link after",
				"row icon +",
				"row none auto end",
			]);

			for (const cell of [[8, 0], [6, 1], [9, 2], [10, 3], [5, 3]] as const) await screen.click(cell);
			assert.deepStrictEqual(screen.opened, [
				"https://example.com/under",
				"https://example.com/icon",
				"https://example.com/auto",
			]);
			assert.strictEqual(popover.open, false);
		} finally {
			screen.stop();
		}
	});

	it("clicks the text block of a pressed span that left the document before the release only while the block stayed, as when the block shows new text", async () => {
		const screen = new Screen(10, 2);
		const text = block("");
		text.append(new Span("before"));
		const names = new Map<Element, string>([[text, "text"]]);
		const clicks: string[] = [];
		try {
			await screen.show(new VStack([{ component: mounted(column(text)), basis: 2, shrink: 0 }]));
			record(clicks, "root", screen.root, names, { types: ["click"] });

			await screen.input(press([2, 0]));
			text.replaceChildren(new Span("after"));
			await screen.tui.draw();
			await screen.input(release([2, 0]));
			assert.deepStrictEqual(clicks, ["root click text 2,0 1"]);

			for (const putBack of [false, true]) {
				await screen.input(press([2, 0]));
				const around = text.parentElement as Box;
				text.remove();
				if (putBack) around.append(text);
				await screen.tui.draw();
				await screen.input(release([2, 0]));
				assert.deepStrictEqual(clicks, ["root click text 2,0 1"], `put back: ${putBack}`);
				around.append(text);
				await screen.tui.draw();
			}
		} finally {
			screen.stop();
		}
	});

	it("sends the pointer events over the ellipsis of a lineClamp to the text it cuts, and none over the rows it hides to the spans in them, as Chrome does", async () => {
		const screen = new Screen(12, 3);
		const command = new Span("npm test\nnpm run lint");
		const text = block("");
		text.append(command);
		Object.assign(text.style, { lineClamp: 1, flexGrow: 1 });
		const tall = new Box();
		Object.assign(tall.style, { width: 1, height: 3 });
		const names = new Map<Element, string>([
			[command, "command"],
			[text, "text"],
		]);
		const clicks: string[] = [];
		try {
			await screen.show(new VStack([{ component: mounted(row(text, tall)), basis: 3, shrink: 0 }]));
			assert.deepStrictEqual(screen.tui.screen(), ["npm test…", "", ""]);
			const hover = hovers(command);
			record(clicks, "root", screen.root, names, { types: ["click"] });

			await screen.input(move([2, 1]), move([8, 0]), move([9, 0]), move([4, 2]));
			assert.deepStrictEqual(hover, ["enter", "leave"]);
			for (const cell of [[8, 0], [2, 1], [9, 0]] as const) await screen.click(cell);
			assert.deepStrictEqual(clicks, ["root click command 8,0 1", "root click text 2,1 1", "root click text 9,0 1"]);
		} finally {
			screen.stop();
		}
	});

	it("lights the ellipsis of a lineClamp with the text it cuts while a press on the ellipsis holds that text", async () => {
		const screen = new Screen(12, 2);
		const command = new Span("npm test\nnpm run lint");
		command.addEventListener("pointerdown", () => (command.style.backgroundColor = rgbColor(200, 0, 0)));
		command.addEventListener("pointerup", () => (command.style.backgroundColor = undefined));
		const text = block("");
		text.append(command);
		text.style.lineClamp = 1;
		const looks = () => [0, 7, 8, 9].map((x) => screen.tui.cell(x, 0).bg.toString(16));
		try {
			await screen.show(new VStack([{ component: mounted(column(text)), basis: 2, shrink: 0 }]));
			const [idle] = looks();
			await screen.input(press([8, 0]));
			assert.deepStrictEqual(looks(), ["c80000", "c80000", "c80000", idle]);
			await screen.input(release([8, 0]));
			assert.deepStrictEqual(looks(), [idle, idle, idle, idle]);
		} finally {
			screen.stop();
		}
	});

	it("gives the ellipsis of a row to the last thing the row shows, as Chrome does: the span a cut ends in or right after, plain text, or the line break a lineClamp stops at", async () => {
		const screen = new Screen(12, 5);
		const cutAfter = new Span("aaaaaaaaa");
		const cutBefore = new Span("bbbbb");
		const afterSpan = block("");
		afterSpan.append(cutAfter, cutBefore);
		const afterPlain = block("ccccccccc");
		afterPlain.append(new Span("bbbbb"));
		for (const cut of [afterSpan, afterPlain]) {
			Object.assign(cut.style, { width: 10, flexShrink: 0, textWrap: "nowrap", textOverflow: "ellipsis" });
		}
		const shown = new Span("npm test");
		const plainBreak = block("");
		plainBreak.append(shown, "\nnpm run lint");
		const spanBreak = block("");
		const breakSpan = new Span("\nnpm run lint");
		spanBreak.append(new Span("npm test"), breakSpan);
		const inside = new Span("abcdefgh\nnext");
		const cutClamp = block("");
		cutClamp.append(inside);
		cutClamp.style.width = 6;
		for (const clamped of [plainBreak, spanBreak, cutClamp]) clamped.style.lineClamp = 1;
		const names = new Map<Element, string>([
			[cutAfter, "a"],
			[cutBefore, "b"],
			[afterPlain, "plain"],
			[plainBreak, "plain break"],
			[breakSpan, "break span"],
			[inside, "inside"],
		]);
		const clicks: string[] = [];
		try {
			const content = column(afterSpan, afterPlain, plainBreak, spanBreak, cutClamp);
			await screen.show(new VStack([{ component: mounted(content), basis: 5, shrink: 0 }]));
			assert.deepStrictEqual(screen.tui.screen(), ["aaaaaaaaa…", "ccccccccc…", "npm test…", "npm test…", "abcde…"]);
			record(clicks, "root", screen.root, names, { types: ["click"] });

			for (const cell of [[9, 0], [9, 1], [8, 2], [8, 3], [5, 4]] as const) await screen.click(cell);
			assert.deepStrictEqual(clicks, [
				"root click a 9,0 1",
				"root click plain 9,1 1",
				"root click plain break 8,2 1",
				"root click break span 8,3 1",
				"root click inside 5,4 1",
			]);
		} finally {
			screen.stop();
		}
	});

	it("sends the moves and the release of a press to whatever is under the pointer, in the top layer or not, as Chrome does without pointer capture", async () => {
		const screen = new Screen(20, 6);
		const text = block("drag over the menu");
		const item = block("item");
		const popover = new Popover();
		Object.assign(popover.style, { top: 2, left: 2 });
		popover.append(item);
		const content = column(text, popover);
		const names = new Map<Element, string>([
			[text, "text"],
			[item, "item"],
			[content, "content"],
		]);
		const events: string[] = [];
		try {
			await screen.show(new LegacyScrollView(mounted(content), { primary: true, scrollbar: "hidden" }));
			popover.show();
			await screen.tui.draw();
			record(events, "root", screen.root, names, { types: ["pointermove", "pointerup"] });

			await screen.input(press([0, 0]), drag([3, 2]), drag([5, 0]), release([5, 0]));
			assert.deepStrictEqual(events.splice(0), [
				"root pointermove item 3,2",
				"root pointermove text 5,0",
				"root pointerup text 5,0",
			]);
			assert.deepStrictEqual(screen.copied, ["drag o"]);

			await screen.input(press([3, 2]), drag([5, 0]), release([5, 0]));
			assert.deepStrictEqual(events, ["root pointermove text 5,0", "root pointerup text 5,0"]);
			assert.deepStrictEqual(screen.copied, ["drag o"]);
		} finally {
			screen.stop();
		}
	});

	it("starts no selection, double click or triple click from a press whose pointerdown was cancelled, as Chrome does", async () => {
		const screen = new Screen(30, 3);
		try {
			await screen.show(
				new LegacyScrollView(mounted(column(block("alpha beta gamma"), block("second line"))), {
					primary: true,
					scrollbar: "hidden",
				}),
			);
			const uncancel = cancel(screen.root, "pointerdown");
			await screen.input(press([0, 0]), drag([8, 0]), release([8, 0]));
			assert.strictEqual(screen.tui.host.hasActiveSelection(), false);
			await screen.click([7, 0], 2);
			assert.strictEqual(screen.tui.host.hasActiveSelection(), false);
			await screen.click([7, 0], 3);
			assert.strictEqual(screen.tui.host.hasActiveSelection(), false);
			assert.deepStrictEqual(screen.copied, []);
			uncancel();

			const uncancelMoves = [cancel(screen.root, "pointermove"), cancel(screen.root, "pointerup")];
			await screen.input(press([0, 0]), drag([5, 0]), release([5, 0]));
			assert.deepStrictEqual(screen.copied, ["alpha "]);
			for (const undo of uncancelMoves) undo();
			await screen.click([7, 0], 2);
			assert.strictEqual(await screen.tui.host.copyActiveSelectionToClipboard(), true);
			assert.deepStrictEqual(screen.copied.at(-1), "beta");

			const keep = cancel(screen.root, "pointerdown");
			await screen.click([0, 1]);
			assert.strictEqual(screen.tui.host.hasActiveSelection(), true);
			keep();
		} finally {
			screen.stop();
		}
	});

	it("opens the link under a click unless a listener cancelled that click", async () => {
		const screen = new Screen(30, 2);
		const link = new AnsiComponentElement({
			render: () => ["see \x1b]8;;https://example.com/a\x07the link\x1b]8;;\x07 here"],
			invalidate: () => {},
		});
		const clicks: string[] = [];
		try {
			await screen.show(new LegacyScrollView(mounted(column(link)), { primary: true, scrollbar: "hidden" }));
			link.addEventListener("click", (event) => clicks.push(`${event.x},${event.y}`));
			const uncancelClick = cancel(screen.root, "click");
			await screen.click([5, 0]);
			assert.deepStrictEqual(screen.opened, []);
			uncancelClick();
			await screen.click([9, 0]);
			assert.deepStrictEqual(screen.opened, ["https://example.com/a"]);
			assert.deepStrictEqual(clicks, ["5,0", "9,0"]);
		} finally {
			screen.stop();
		}
	});

	it("sends a press on a legacy scroll bar drawn over the content to its scroll view's element, drags the bar only when that pointerdown was not cancelled, and leaves the bar to the content while a search is open", async () => {
		const screen = new Screen(20, 4);
		const content = column(...lines(20));
		const names = new Map<Element, string>();
		const events: string[] = [];
		try {
			const view = new LegacyScrollView(mounted(content), {
				primary: true,
				scrollbar: "auto",
				scrollbarHideDelayMs: 60_000,
			});
			await screen.show(view);
			const hover = hovers(content.children[1]!);
			await screen.input(wheel("down", [0, 0]));
			assert.match(screen.tui.screen()[0]!, /^line 1 +┃$/);
			const bar = screen.tui.host.elementOf(view)!;
			names.set(bar, "bar");
			names.set(content.children[0]!, "line 0");
			record(events, "root", screen.root, names, { types: ["pointerdown"] });
			await screen.input(move([0, 0]), move([19, 0]));
			assert.deepStrictEqual(hover, ["enter", "leave"]);

			const uncancel = cancel(screen.root, "pointerdown");
			await screen.input(press([19, 0]), drag([19, 3]), release([19, 3]));
			assert.strictEqual(view.scrollTop, 1);
			uncancel();
			await screen.input(press([19, 0]), drag([19, 3]), release([19, 3]));
			assert.strictEqual(view.scrollTop, 16);
			assert.deepStrictEqual(events.splice(0), ["root pointerdown bar 19,0", "root pointerdown bar 19,0"]);

			view.scrollTo(0);
			screen.tui.host.openSearch("line");
			await screen.tui.draw();
			assert.match(screen.tui.screen()[0]!, /^line 0 +[┃█]$/);
			await screen.input(press([19, 0]), drag([19, 3]), release([19, 3]));
			assert.strictEqual(view.scrollTop, 0);
			assert.deepStrictEqual(events, ["root pointerdown line 0 19,0"]);
		} finally {
			screen.stop();
		}
	});

	it("opens no link under a legacy scroll bar drawn over it, also while a search leaves the bar's presses to the content", async () => {
		const screen = new Screen(20, 8);
		const rows = Array.from({ length: 20 }, (_, index) =>
			line(link(`https://example.com/${index}`, `${String(index).padStart(2, "0")}abcdefghijklmnopqr`)),
		);
		try {
			const view = new LegacyScrollView(mounted(column(...rows)), {
				primary: true,
				scrollbar: "auto",
				scrollbarHideDelayMs: 60_000,
			});
			await screen.show(view);
			assert.match((await screen.input(wheel("down", [0, 0])))[0]!, /^01abcdefghijklmnopq┃$/);
			await screen.click([19, 0]);
			view.scrollTo(0);
			screen.tui.host.openSearch("abc");
			assert.match((await screen.tui.draw())[0]!, /^00abcdefghijklmnopq[┃█]$/);
			await screen.click([19, 0]);
			assert.deepStrictEqual(screen.opened, []);
			await screen.click([18, 4]);
			assert.deepStrictEqual(screen.opened, ["https://example.com/4"]);
		} finally {
			screen.stop();
		}
	});

	it("lights up the search's previous and next buttons under the pointer, and more while it presses them", async () => {
		const tui = new TestTui(60, 8);
		tui.host.setLayoutRoot(page(column(...lines(3))));
		await tui.start();
		setTerminalColors(tui.document, { background: { r: 0, g: 0, b: 0 } });
		tui.document.theme = new Theme({ text: rgbColor(200, 200, 200) });
		tui.host.openSearch("line");
		const rows = await tui.draw();
		const y = rows.findIndex((row) => row.includes("Next"));
		const cells = ["Prev", "Next"].map((label): Cell => [rows[y]!.indexOf(label), y]);
		const looks = async (...inputs: string[]) => {
			for (const input of inputs) tui.terminal.sendInput(input);
			await tui.draw();
			return cells.map(([x]) => tui.cell(x, y).bg.toString(16));
		};
		const [idle] = await looks();
		const [hovered, pressed] = ["101010", "1c1c1c"];
		const [previous, next] = cells as [Cell, Cell];

		assert.deepStrictEqual(await looks(move(previous)), [hovered, idle]);
		assert.deepStrictEqual(await looks(move(next)), [idle, hovered]);
		assert.deepStrictEqual(await looks(press(next)), [idle, pressed]);
		assert.deepStrictEqual(await looks(release(next)), [idle, hovered]);
		assert.deepStrictEqual(await looks(press(next), drag([1, 6])), [idle, idle]);
		assert.deepStrictEqual(await looks(release([1, 6])), [idle, idle]);

		tui.document.theme = null;
		assert.deepStrictEqual(await looks(move(previous)), [idle, idle]);
		tui.stop();
	});

	it("drags the scroll bar down a view in the rest of the document from its thumb, and selects no text", async () => {
		const screen = new Screen(20, 8);
		const view = list(20, 5);
		const tops: number[] = [];
		try {
			await screen.show(mounted(column(block("above"), view, ...lines(2, "below"))));
			assert.match(screen.tui.screen()[1]!, /^item 0 +┃$/);
			await screen.input(press([19, 1]));
			for (const row of [2, 4, 1]) {
				await screen.input(drag([19, row]));
				tops.push(view.scrollTop);
			}
			await screen.input(release([19, 1]), move([19, 4]));
			assert.deepStrictEqual([...tops, view.scrollTop, screen.copied], [5, 15, 0, 0, []]);
		} finally {
			screen.stop();
		}
	});

	it("drags the scroll bar across a view in the transcript from its thumb, as across the viewport of a wide diagram", async () => {
		const screen = new Screen(20, 6);
		const view = strip(60);
		view.style.height = 2;
		withoutScrollbars(view, false);
		const columns: number[] = [];
		try {
			await screen.show(page(column(...lines(2), view, ...lines(10, "below"))));
			assert.strictEqual(screen.tui.screen()[3], `${"━".repeat(7)}${"─".repeat(13)}`);
			await screen.input(press([1, 3]));
			for (const x of [7, 19, 0]) {
				await screen.input(drag([x, 3]));
				columns.push(view.scrollLeft);
			}
			await screen.input(release([0, 3]));
			const { scrollTop } = screen.tui.document.scrollingElement!;
			assert.deepStrictEqual([...columns, scrollTop, screen.copied], [18, 40, 0, 0, []]);
		} finally {
			screen.stop();
		}
	});

	it("drags no scroll bar of a view in the rest of the document from a press whose pointerdown was cancelled", async () => {
		const screen = new Screen(20, 8);
		const view = list(20, 5);
		const names = new Map<Element, string>([[view, "list"]]);
		const events: string[] = [];
		try {
			await screen.show(mounted(column(block("above"), view, ...lines(2, "below"))));
			record(events, "root", screen.root, names, { types: ["pointerdown"] });
			const uncancel = cancel(screen.root, "pointerdown");
			await screen.input(press([19, 1]), drag([19, 4]), release([19, 4]));
			assert.strictEqual(view.scrollTop, 0);
			uncancel();
			await screen.input(press([19, 1]), drag([19, 4]), release([19, 4]));
			assert.strictEqual(view.scrollTop, 15);
			assert.deepStrictEqual(events, ["root pointerdown list 19,1", "root pointerdown list 19,1"]);
			assert.deepStrictEqual(screen.copied, []);
		} finally {
			screen.stop();
		}
	});

	it("keeps dragging the scroll bar of a view in the rest of the document while the pointer passes over other elements, until the release", async () => {
		const screen = new Screen(20, 8);
		const view = list(20, 5);
		const tops: number[] = [];
		try {
			await screen.show(mounted(column(block("above"), view, ...lines(2, "below"))));
			await screen.input(press([19, 1]));
			// Over an item of the view, then a line below the view, then the line above it.
			for (const cell of [[5, 3], [5, 7], [5, 0]] satisfies Cell[]) {
				await screen.input(drag(cell));
				tops.push(view.scrollTop);
			}
			await screen.input(release([5, 0]), move([19, 4]));
			assert.deepStrictEqual([...tops, view.scrollTop, screen.copied], [10, 15, 0, 0, []]);
		} finally {
			screen.stop();
		}
	});

	it("gives a legacy component its presses, drags and releases in its own coordinates and its clicks as before, none after a cancelled pointerdown and no click after a cancelled click", async () => {
		const screen = new Screen(20, 4);
		const top = block("top");
		const legacy = new Legacy(["legacy 0", "legacy 1"], (event) =>
			event.type === "press" ? { capture: true, focus: true } : { handled: true },
		);
		const events: string[] = [];
		try {
			await screen.show(
				new VStack([
					{ component: mounted(column(top)), basis: 1, shrink: 0 },
					{ component: legacy, basis: 2, shrink: 0 },
				]),
			);
			const element = screen.tui.host.elementOf(legacy)!;
			record(events, "root", screen.root, new Map([[element, "legacy"]]), {
				types: ["pointerdown", "pointerup", "click"],
			});

			const uncancelPress = cancel(screen.root, "pointerdown");
			await screen.input(press([3, 2]), drag([5, 3]), release([5, 3]));
			assert.deepStrictEqual(legacy.mouse, []);
			assert.strictEqual(screen.tui.host.getFocusedComponent(), null);
			uncancelPress();

			await screen.input(press([3, 2]), drag([5, 3]), drag([12, 3]), release([12, 3]));
			assert.deepStrictEqual(legacy.mouse, ["press 3,1", "drag 5,2", "drag 12,2", "release 12,2"]);
			assert.strictEqual(screen.tui.host.getFocusedComponent(), legacy);

			legacy.mouse.length = 0;
			const uncancelClick = cancel(screen.root, "click");
			await screen.click([4, 2]);
			assert.deepStrictEqual(legacy.mouse, ["press 4,1", "release 4,1"]);
			uncancelClick();
			await screen.click([4, 2]);
			assert.deepStrictEqual(legacy.mouse, ["press 4,1", "release 4,1", "press 4,1", "release 4,1", "click 4,1 1"]);
			assert.deepStrictEqual(events, [
				"root pointerdown legacy 3,2",
				"root pointerup other 5,3",
				"root click other 5,3 1",
				"root pointerdown legacy 3,2",
				"root pointerup other 12,3",
				"root click other 12,3 1",
				"root pointerdown legacy 4,2",
				"root pointerup legacy 4,2",
				"root click legacy 4,2 1",
				"root pointerdown legacy 4,2",
				"root pointerup legacy 4,2",
				"root click legacy 4,2 2",
			]);
		} finally {
			screen.stop();
		}
	});

	it("scrolls with the wheel over the rest of the document as before, components first, unless the wheel event was cancelled", async () => {
		const screen = new Screen(20, 4);
		const content = column(...lines(20));
		const wheels = new Legacy(["wheels"], (event) => (event.type === "wheel" ? { handled: true } : undefined));
		const events: string[] = [];
		try {
			const view = new LegacyScrollView(mounted(content), { primary: true, scrollbar: "hidden" });
			await screen.show(
				new VStack([
					{ component: view, basis: 3, shrink: 0 },
					{ component: wheels, basis: 1, shrink: 0 },
				]),
			);
			const names = new Map<Element, string>([
				[content.children[1]!, "line 1"],
				[screen.tui.host.elementOf(wheels)!, "wheels"],
			]);
			record(events, "root", screen.root, names, { types: ["wheel"] });
			const uncancel = cancel(screen.root, "wheel");
			await screen.input(wheel("down", [2, 1]), wheel("down", [2, 3]));
			assert.strictEqual(view.scrollTop, 0);
			assert.deepStrictEqual(wheels.mouse, []);
			uncancel();
			await screen.input(wheel("down", [2, 1]), wheel("down", [2, 3]));
			assert.strictEqual(view.scrollTop, 1);
			assert.deepStrictEqual(wheels.mouse, ["wheel 2,0"]);
			assert.deepStrictEqual(events, [
				"root wheel line 1 2,1 1",
				"root wheel wheels 2,3 1",
				"root wheel line 1 2,1 1",
				"root wheel wheels 2,3 1",
			]);
		} finally {
			screen.stop();
		}
	});

	it("counts quick clicks for click's detail as in the top layer, while the host still selects the word and then the line", async () => {
		const screen = new Screen(30, 3, { copyOnSelect: false });
		const text = block("alpha beta gamma");
		const details: number[] = [];
		try {
			await screen.show(new LegacyScrollView(mounted(column(text)), { primary: true, scrollbar: "hidden" }));
			text.addEventListener("click", (event) => details.push(event.detail));
			await screen.click([7, 0], 2);
			await screen.tui.host.copyActiveSelectionToClipboard();
			await screen.click([7, 0]);
			await screen.tui.host.copyActiveSelectionToClipboard();
			assert.deepStrictEqual(details, [1, 2, 3]);
			assert.deepStrictEqual(screen.copied, ["beta", "alpha beta gamma"]);
		} finally {
			screen.stop();
		}
	});

	it("scrolls a view in the rest of the document sideways with the sideways wheel and with Shift and the wheel, unless the wheel event was cancelled", async (t) => {
		const time = clock(t);
		const screen = new Screen(20, 6);
		const view = strip(40);
		const names = new Map<Element, string>([[view.children[0]!, "strip"]]);
		const events: string[] = [];
		const columns: number[] = [];
		const at: Cell = [2, 1];
		const turns = async (...buttons: number[]) => {
			for (const button of buttons) {
				time.tick(16);
				await screen.input(turn(button, at));
				columns.push(view.scrollLeft);
			}
		};
		try {
			await screen.show(page(column(block("above"), view, ...lines(10))));
			record(events, "root", screen.root, names, { types: ["wheel"] });
			// Right, right, left, Shift and down, Shift and up.
			await turns(67, 67, 66, 69, 68);
			const uncancel = cancel(screen.root, "wheel");
			await turns(67, 69);
			uncancel();
			assert.deepStrictEqual(columns, [1, 2, 1, 3, 1, 1, 1]);
			assert.strictEqual(screen.tui.document.scrollingElement?.scrollTop, 0);
			assert.deepStrictEqual(events, [
				"root wheel strip 2,1 1,0",
				"root wheel strip 2,1 1,0",
				"root wheel strip 2,1 -1,0",
				"root wheel strip 2,1 2,0",
				"root wheel strip 2,1 -2,0",
				"root wheel strip 2,1 1,0",
				"root wheel strip 2,1 2,0",
			]);
		} finally {
			screen.stop();
		}
	});

	it("keeps a swipe up and down on the rest of the document through a few sideways reports, while a view in it that scrolls sideways slides past under the pointer", async (t) => {
		const time = clock(t);
		const screen = new Screen(20, 6);
		const view = strip(40);
		const turns = async (at: Cell, ...buttons: number[]) => {
			for (const button of buttons) {
				time.tick(16);
				await screen.input(turn(button, at));
			}
		};
		try {
			await screen.show(page(column(...lines(3), view, ...lines(20, "below"))));
			const scrolling = screen.tui.document.scrollingElement!;
			// The view comes under the pointer after two rows, while the terminal sends sideways reports among the others.
			await turns([2, 1], 65, 67, 65, 67, 67, 65, 67);
			assert.deepStrictEqual([scrolling.scrollTop, view.scrollLeft], [3, 0]);
			assert.deepStrictEqual(screen.locate("ssss"), [0, 0]);

			// The wheel rests, and a sideways turn over the view scrolls it.
			time.tick(250);
			await turns([2, 0], 67, 67);
			assert.deepStrictEqual([scrolling.scrollTop, view.scrollLeft], [3, 2]);
		} finally {
			screen.stop();
		}
	});

	it("scrolls the transcript vertically right after a trackpad sideways pan over a wide diagram, whether parked mid-diagram or against its edge", async (t) => {
		const time = clock(t);
		const screen = new Screen(20, 12);
		const diagram = new ScrollView();
		Object.assign(diagram.style, { height: 8, overflowX: "auto", overflowY: "hidden" });
		withoutScrollbars(diagram);
		for (let index = 0; index < 8; index++) {
			const line = block(`d${index}-${"x".repeat(97)}`);
			line.style.width = 100;
			diagram.append(line);
		}
		const at: Cell = [5, 4];
		const replay = async (chunks: readonly (readonly [dtMs: number, buttons: readonly number[]])[]) => {
			for (const [dtMs, buttons] of chunks) {
				time.tick(dtMs);
				await screen.input(...buttons.map((button) => turn(button, at)));
			}
		};
		// Real macOS trackpad gesture: 536 ms rightward pan (46 cols, parked mid-diagram < maxLeft 80), followed 133 ms
		// later (< 200 ms) by a downward swipe carrying opposite-direction sideways drift packets.
		const midDiagramPanThenVertical: readonly (readonly [number, readonly number[]])[] = [
			[1050, [67]],
			[17, [67]],
			[23, [65, 67, 67]],
			[14, [67, 67, 67]],
			[19, [65, 67, 67]],
			[15, [67, 67, 67]],
			[16, [67, 67, 67]],
			[16, [67, 67, 67]],
			[17, [67, 67]],
			[16, [65, 67, 67]],
			[17, [67]],
			[18, [67]],
			[16, [67, 67]],
			[16, [67]],
			[17, [67, 67]],
			[16, [67]],
			[17, [67]],
			[17, [67, 67]],
			[15, [67]],
			[17, [67, 67]],
			[17, [67]],
			[16, [67]],
			[17, [67]],
			[16, [67]],
			[18, [67]],
			[33, [67]],
			[16, [67]],
			[17, [67]],
			[37, [67]],
			[29, [67]],
		];
		const downwardSwitchChunks: readonly (readonly [number, readonly number[]])[] = [
			[133, [65, 66]],
			[17, [65, 65, 65, 66]],
			[18, [65]],
			[18, [65, 66]],
			[14, [65]],
			[59, [65]],
			[34, [65]],
			[50, [65]],
			[33, [65]],
			[67, [65]],
			[67, [65]],
			[83, [65]],
		];
		try {
			await screen.show(page(column(...lines(2), diagram, ...lines(40, "below"))));
			const scrolling = screen.tui.document.scrollingElement!;
			scrolling.scrollTop = 2;
			await screen.tui.draw();

			await replay(midDiagramPanThenVertical);
			assert.strictEqual(scrolling.scrollTop, 2);
			assert.strictEqual(diagram.scrollLeft, 46);
			await replay(downwardSwitchChunks);
			assert.strictEqual(scrolling.scrollTop, 15);
			assert.strictEqual(diagram.scrollLeft, 45);

			// Scroll back so the diagram is under `at`, pan to its right edge (80) plus trailing momentum, then immediately
			// swipe down with slight rightward drift.
			scrolling.scrollTop = 2;
			await screen.tui.draw();
			time.tick(300);
			for (let step = 0; step < 50; step++) await replay([[16, [67]]]);
			assert.deepStrictEqual([scrolling.scrollTop, diagram.scrollLeft], [2, 80]);
			await replay([
				[16, [65, 67]],
				[16, [65]],
				[16, [65, 67]],
			]);
			assert.deepStrictEqual([scrolling.scrollTop, diagram.scrollLeft], [4, 80]);

			// After a pause, an upward swipe whose first packet is a sideways finger-landing micro-tilt still scrolls up.
			scrolling.scrollTop = 6;
			diagram.scrollLeft = 40;
			await screen.tui.draw();
			await replay([
				[805, [67]],
				[8, [64, 67]],
				[16, [64]],
				[21, [64, 67]],
				[17, [64]],
				[18, [64, 67]],
				[33, [64]],
				[11, [67]],
				[22, [64]],
			]);
			assert.strictEqual(scrolling.scrollTop, 0);
		} finally {
			screen.stop();
		}
	});

	it("rails angled Termy sub-cell horizontal swipes in bounds and against edges without vertical leakage, while switching axes smoothly", async (t) => {
		const time = clock(t);
		const screen = new Screen(20, 12);
		const diagram = new ScrollView();
		Object.assign(diagram.style, { height: 8, overflowX: "auto", overflowY: "hidden" });
		withoutScrollbars(diagram);
		for (let index = 0; index < 8; index++) {
			const line = block(`d${index}-${"x".repeat(297)}`);
			line.style.width = 300;
			diagram.append(line);
		}
		const at: Cell = [5, 4];
		const swipeTermy = async (options: {
			angleDeg: number;
			speedPtPerSec: number;
			durationMs?: number;
			dirX?: -1 | 1;
			dirY?: -1 | 1;
		}) => {
			const { angleDeg, speedPtPerSec, durationMs = 500, dirX = 1, dirY = 1 } = options;
			const frameMs = 8;
			const rad = (angleDeg * Math.PI) / 180;
			const vxPt = Math.cos(rad) * speedPtPerSec * dirX;
			const vyPt = Math.sin(rad) * speedPtPerSec * dirY;
			let remX = 0;
			let remY = 0;
			const frames = Math.round(durationMs / frameMs);
			for (let frame = 0; frame < frames; frame++) {
				time.tick(frameMs);
				remX += (vxPt * frameMs) / 1000;
				remY += (vyPt * frameMs) / 1000;
				const cols = Math.trunc(remX / 8.5);
				remX -= cols * 8.5;
				const rows = Math.trunc(remY / 19.0);
				remY -= rows * 19.0;
				const packets: string[] = [];
				const rowButton = rows >= 0 ? 65 : 64;
				for (let step = 0; step < Math.abs(rows); step++) packets.push(turn(rowButton, at));
				const colButton = cols >= 0 ? 67 : 66;
				for (let step = 0; step < Math.abs(cols); step++) packets.push(turn(colButton, at));
				if (packets.length > 0) await screen.input(...packets);
			}
		};

		try {
			await screen.show(page(column(...lines(10), diagram, ...lines(40, "below"))));
			const scrolling = screen.tui.document.scrollingElement!;
			const maxLeft = 280;

			for (const [angleDeg, speedPtPerSec, durationMs] of [
				[16, 280, 500],
				[18, 110, 800],
				[24, 750, 450],
			] as const) {
				scrolling.scrollTop = 10;
				diagram.scrollLeft = 20;
				await screen.tui.draw();
				time.tick(300);
				await swipeTermy({ angleDeg, speedPtPerSec, durationMs });
				assert.strictEqual(scrolling.scrollTop, 10);
				assert.ok(diagram.scrollLeft > 20);
			}

			scrolling.scrollTop = 10;
			diagram.scrollLeft = maxLeft - 15;
			await screen.tui.draw();
			time.tick(300);
			await swipeTermy({ angleDeg: 15, speedPtPerSec: 360, durationMs: 500 });
			assert.deepStrictEqual([scrolling.scrollTop, diagram.scrollLeft], [10, maxLeft]);

			scrolling.scrollTop = 10;
			diagram.scrollLeft = 0;
			await screen.tui.draw();
			time.tick(300);
			await swipeTermy({ angleDeg: 15, speedPtPerSec: 320, durationMs: 500, dirX: -1 });
			assert.deepStrictEqual([scrolling.scrollTop, diagram.scrollLeft], [10, 0]);

			scrolling.scrollTop = 10;
			diagram.scrollLeft = 20;
			await screen.tui.draw();
			time.tick(300);
			await swipeTermy({ angleDeg: 12, speedPtPerSec: 320, durationMs: 240 });
			const leftAfterPan = diagram.scrollLeft;
			assert.strictEqual(scrolling.scrollTop, 10);
			time.tick(80);
			await swipeTermy({ angleDeg: 82, speedPtPerSec: 420, durationMs: 200 });
			assert.strictEqual(scrolling.scrollTop, 13);
			assert.strictEqual(diagram.scrollLeft, leftAfterPan);

			scrolling.scrollTop = 10;
			await screen.tui.draw();
			time.tick(80);
			await swipeTermy({ angleDeg: 8, speedPtPerSec: 520, durationMs: 200 });
			assert.ok(diagram.scrollLeft > leftAfterPan);
			assert.strictEqual(scrolling.scrollTop, 10);

			scrolling.scrollTop = 10;
			diagram.scrollLeft = 20;
			await screen.tui.draw();
			time.tick(300);
			await swipeTermy({ angleDeg: 10, speedPtPerSec: 450, durationMs: 200 });
			assert.strictEqual(scrolling.scrollTop, 10);
			time.tick(16);
			await swipeTermy({ angleDeg: 85, speedPtPerSec: 600, durationMs: 200 });
			assert.strictEqual(scrolling.scrollTop, 15);
		} finally {
			screen.stop();
		}
	});

	it("takes the wheel with Shift held over a legacy scroll bar as a turn up or down, though the views under it scroll sideways", async (t) => {
		const time = clock(t);
		const screen = new Screen(20, 4);
		const strips = Array.from({ length: 20 }, () => strip(40));
		const view = new LegacyScrollView(mounted(column(...strips)), {
			primary: true,
			follow: "end",
			scrollbar: "auto",
			scrollbarHideDelayMs: 60_000,
		});
		const turnAfterRest = async (at: Cell, button: number) => {
			time.tick(250);
			await screen.input(turn(button, at));
		};
		try {
			await screen.show(view);
			await screen.input(wheel("up", [0, 0]));
			const top = view.scrollTop;
			await turnAfterRest([19, 1], 68);
			assert.strictEqual(view.scrollTop, top - 1);
			await turnAfterRest([19, 1], 69);
			assert.strictEqual(view.scrollTop, top);
			assert.deepStrictEqual(strips.filter((each) => each.scrollLeft !== 0), []);

			await turnAfterRest([2, 1], 69);
			assert.deepStrictEqual([view.scrollTop, strips[top + 1]!.scrollLeft], [top, 2]);
		} finally {
			screen.stop();
		}
	});

	it("keeps a dialog that closes on a click outside it open after a drag from inside it to its backdrop that selects its text, and after one the other way, and clicks the dialog", async () => {
		const screen = new Screen(30, 8);
		const dialog = new Dialog();
		dialog.closeOnOutsideClick = true;
		const text = block("alpha beta gamma");
		dialog.append(text);
		const names = new Map<Element, string>([
			[dialog, "dialog"],
			[text, "text"],
		]);
		const events: string[] = [];
		try {
			await screen.show(page(column(...lines(8))));
			screen.root.append(dialog);
			dialog.showModal();
			await screen.tui.draw();
			record(events, "root", screen.root, names, { types: ["click"] });
			const [x, y] = screen.locate("alpha");

			await screen.input(press([x + 6, y]), drag([x + 9, y]), drag([29, 7]), release([29, 7]));
			assert.deepStrictEqual([dialog.open, screen.copied], [true, ["beta gamma"]]);
			await screen.input(press([0, 0]), drag([x + 2, y]), release([x + 2, y]));
			assert.strictEqual(dialog.open, true);
			await screen.click([0, 0]);
			assert.strictEqual(dialog.open, false);
			assert.deepStrictEqual(events, [
				"root click dialog 29,7 1",
				`root click dialog ${x + 2},${y} 1`,
				"root click dialog 0,0 1",
			]);
		} finally {
			screen.stop();
		}
	});

	it("keeps a popover that closes on a click outside it open after a drag from inside it that ends outside it", async () => {
		const screen = new Screen(30, 6);
		const popover = new Popover();
		Object.assign(popover.style, { top: 1, left: 12 });
		popover.closeOnOutsideClick = true;
		popover.append(block("menu item"));
		try {
			await screen.show(page(column(...lines(6))));
			screen.root.append(popover);
			popover.show();
			await screen.tui.draw();
			const at = screen.locate("menu");
			await screen.input(press(at), drag([at[0], at[1] + 2]), drag([2, 4]), release([2, 4]));
			assert.strictEqual(popover.open, true);
			await screen.click([2, 4]);
			assert.strictEqual(popover.open, false);
		} finally {
			screen.stop();
		}
	});
});
