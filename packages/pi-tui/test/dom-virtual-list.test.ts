import assert from "node:assert";
import { after, before, describe, it, type TestContext } from "node:test";
import { Markdown } from "../src/components/markdown.ts";
import { DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { Box, type Element } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { Span, TextBlock } from "../src/dom/text.ts";
import { Input, TextArea } from "../src/dom/text-control.ts";
import { VirtualList } from "../src/dom/virtual-list.ts";
import { ElementSearchIndex } from "../src/tui-dom-search.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import { defaultMarkdownTheme } from "./test-themes.ts";
import { TestTui } from "./test-tui.ts";

const KEYS = {
	pageUp: "\x1b[5~",
	pageDown: "\x1b[6~",
	top: "\x1b[1;5H",
	bottom: "\x1b[1;5F",
	previousPrompt: "\x1b[1;6A",
	nextPrompt: "\x1b[1;6B",
	search: "\x06",
	down: "\x1b[B",
	up: "\x1b[A",
	escape: "\x1b",
};

const press = (x1: number, y1: number, button = 0) => `\x1b[<${button};${x1};${y1}M`;
const drag = (x1: number, y1: number) => `\x1b[<32;${x1};${y1}M`;
const release = (x1: number, y1: number, button = 0) => `\x1b[<${button};${x1};${y1}m`;
const wheel = (direction: "up" | "down", x1: number, y1: number) =>
	`\x1b[<${direction === "up" ? 64 : 65};${x1};${y1}M`;

function createDocumentHarness(columns = 60, rows = 16) {
	let cols = columns;
	let height = rows;
	const document = new TuiDocument({ requestRender: () => {} });
	const render = (nextCols = cols, nextRows = height): string[] => {
		cols = nextCols;
		height = nextRows;
		layoutDocument(document, cols, height);
		const buffer = new CellBuffer(cols, height);
		paintDocument(document, buffer);
		return Array.from({ length: height }, (_, y) => buffer.rowText(y).trimEnd());
	};
	return { document, render };
}

function mountedRoot(root: Box): DomComponent {
	return { [DOM_ELEMENT]: () => root, render: () => [], invalidate: () => {} };
}

interface ChatItem {
	readonly id: string;
	text: string;
	extraLines?: number;
	collapsed?: boolean;
	detail?: string;
	framed?: boolean;
	markdownTable?: string;
	nowrapEllipsis?: boolean;
}

function buildMessageBox(item: ChatItem): Box {
	const wrapper = new Box();
	wrapper.style.paddingTop = 1;
	const row = new Box();
	row.style.flexDirection = "row";
	const marker = new TextBlock("● ");
	Object.assign(marker.style, { width: 2, flexShrink: 0, userSelect: "none" });
	const body = new Box();
	Object.assign(body.style, { flexGrow: 1, flexShrink: 1, flexBasis: 0 });

	if (item.framed) {
		const framed = new Box();
		framed.style.borderStyle = "solid";
		framed.append(new TextBlock(item.text));
		body.append(framed);
	} else if (item.markdownTable) {
		const md = new Markdown(item.markdownTable, 0, 0, defaultMarkdownTheme);
		body.append(md[DOM_ELEMENT]());
	} else {
		const main = new TextBlock(item.text);
		if (item.nowrapEllipsis) {
			Object.assign(main.style, { textWrap: "nowrap", textOverflow: "ellipsis" });
		}
		body.append(main);
	}

	if (item.detail !== undefined) {
		const detail = new TextBlock(item.detail);
		detail.hidden = item.collapsed === true;
		body.append(detail);
	}

	row.append(marker, body);
	wrapper.append(row);
	return wrapper;
}

describe("VirtualList DOM engine and TuiDomScreen integration", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("keeps mounted children O(viewport) (< 60) across 10,000 variable-height items with exact Fenwick offsets and gap handling", () => {
		const { document, render } = createDocumentHarness(50, 14);
		const list = new VirtualList<{ readonly id: number; readonly lines: number }>();
		Object.assign(list.style, { flexGrow: 1, flexBasis: 0, gap: 1, scrollbarWidth: "auto" });

		assert.strictEqual(list.indexAtOffset(0), -1);
		assert.strictEqual(list.getItemOffset(-3), 0);
		assert.strictEqual(list.getItemOffset(0), 0);
		assert.strictEqual(list.getItemOffset(10), 0);
		assert.strictEqual(list.getItemHeight(0), 0);

		const items = Array.from({ length: 10_000 }, (_, id) => ({
			id,
			lines: id % 7 === 0 ? 0 : (id % 5) + 1,
		}));
		const elementCache = new Map<number, Element>();
		list.items = items;
		list.itemKey = (item) => item.id;
		list.estimateHeight = (item) => item.lines;
		list.renderItem = (item) => {
			let el = elementCache.get(item.id);
			if (!el) {
				if (item.lines === 0) {
					const empty = new Box();
					empty.hidden = true;
					el = empty;
				} else {
					const text = Array.from({ length: item.lines }, (_, r) => `msg-${item.id}-line-${r}`).join("\n");
					el = new TextBlock(text);
				}
				elementCache.set(item.id, el);
			}
			return el;
		};
		document.root.append(list);

		const screenTop = render();
		assert.ok(list.children.length > 0 && list.children.length < 60, `expected < 60 children, got ${list.children.length}`);
		assert.strictEqual(screenTop[1]?.slice(0, 12), "msg-1-line-0");

		let expectedOffset = 0;
		for (let i = 0; i < 200; i++) {
			assert.strictEqual(list.getItemOffset(i), expectedOffset);
			assert.strictEqual(list.getItemHeight(i), items[i]!.lines);
			if (items[i]!.lines > 0) {
				assert.strictEqual(list.indexAtOffset(expectedOffset), i);
				assert.strictEqual(list.indexAtOffset(expectedOffset + items[i]!.lines - 1), i);
				if (i < items.length - 1) {
					assert.strictEqual(list.indexAtOffset(expectedOffset + items[i]!.lines), i);
				}
			}
			expectedOffset += items[i]!.lines + 1;
		}
		const expectedTotal = items.reduce((sum, it) => sum + it.lines, 0) + (items.length - 1);
		assert.strictEqual(list.getItemOffset(items.length), expectedTotal);
		assert.strictEqual(list.getItemOffset(items.length + 50), expectedTotal);

		list.scrollToIndex(5_000, { block: "start" });
		render();
		assert.ok(list.children.length < 60, `expected < 60 children at middle, got ${list.children.length}`);
		const keptRef = elementCache.get(5_001)!;
		assert.ok(list.children.includes(keptRef));
		list.scrollTop += 1;
		render();
		assert.strictEqual(keptRef.parent, list);
		assert.ok(list.children.length < 60);

		list.scrollToBottom();
		render();
		assert.ok(list.children.length < 60, `expected < 60 children at bottom, got ${list.children.length}`);

		const giantItems = [
			{ id: 1, lines: 2 },
			{ id: 2, lines: 100 },
			{ id: 3, lines: 2 },
		];
		elementCache.clear();
		list.items = giantItems;
		list.scrollToIndex(1, { block: "start", offset: 45 });
		render();
		assert.strictEqual(list.children.length, 3);
	});

	it("follows streaming additions with stickToBottom, shows Jump to bottom on 1-row wheel up, and resumes on indicator click", async () => {
		const tui = new TestTui(48, 10, {
			scrollToEndIndicator: () => " ↓ Jump to bottom ",
			wheelScrollLines: 1,
		});
		const root = new Box();
		Object.assign(root.style, { flexGrow: 1, flexBasis: 0 });
		const list = new VirtualList<{ readonly id: number; text: string }>();
		Object.assign(list.style, { flexGrow: 1, flexBasis: 0 });
		list.stickToBottom = true;

		const blocks = new Map<number, TextBlock>();
		const data = Array.from({ length: 30 }, (_, id) => ({ id, text: `entry ${id}` }));
		list.items = data;
		list.itemKey = (item) => item.id;
		list.renderItem = (item) => {
			let block = blocks.get(item.id);
			if (!block) {
				block = new TextBlock(item.text);
				blocks.set(item.id, block);
			} else {
				block.textContent = item.text;
			}
			return block;
		};
		root.append(list);
		tui.host.setLayoutRoot(mountedRoot(root));
		tui.document.scrollingElement = list;
		await tui.start();
		await tui.draw();

		assert.strictEqual(tui.host.isFollowingOutput, true);
		assert.strictEqual(list.isAtBottom, true);
		assert.ok(tui.screen()[9]?.startsWith("entry 29"));
		assert.ok(!tui.screen().some((line) => line.includes("Jump to bottom")));

		list.items = [...list.items, { id: 30, text: "entry 30 line A\nentry 30 line B" }];
		await tui.draw();
		assert.strictEqual(tui.host.isFollowingOutput, true);
		assert.ok(tui.screen()[8]?.startsWith("entry 30 line A"));
		assert.ok(tui.screen()[9]?.startsWith("entry 30 line B"));

		const topBeforeWheel = tui.host.viewportTop;
		tui.terminal.sendInput(wheel("up", 10, 5));
		await tui.flush();
		assert.strictEqual(tui.host.viewportTop, topBeforeWheel - 1);
		assert.strictEqual(tui.host.isFollowingOutput, false);
		assert.strictEqual(list.isAtBottom, false);
		assert.ok(tui.screen()[9]?.includes("Jump to bottom"));
		assert.match(tui.cell(47, 9).chars, /^[│┃█]$/);

		const anchorLine = tui.screen()[0];
		list.items = [...list.items, { id: 31, text: "entry 31 while detached" }];
		await tui.draw();
		assert.strictEqual(tui.screen()[0], anchorLine);
		assert.strictEqual(tui.host.isFollowingOutput, false);

		const indicatorCol = (tui.screen()[9] ?? "").indexOf("Jump to bottom") + 3;
		tui.terminal.sendInput(press(indicatorCol + 1, 10));
		tui.terminal.sendInput(release(indicatorCol + 1, 10));
		await tui.flush();

		assert.strictEqual(tui.host.isFollowingOutput, true);
		assert.strictEqual(list.isAtBottom, true);
		assert.ok(tui.screen()[9]?.startsWith("entry 31 while detached"));
		assert.ok(!tui.screen().some((line) => line.includes("Jump to bottom")));

		list.items = [...list.items, { id: 32, text: "entry 32 resumed" }];
		await tui.draw();
		assert.ok(tui.screen()[9]?.startsWith("entry 32 resumed"));
		tui.stop();
	});

	it("preserves the top reading anchor with zero row jump across dramatic fold/expand above viewport, upward unmeasured wheeling, and 80 -> 48 -> 120 width resizes", () => {
		const { document, render } = createDocumentHarness(80, 12);
		const list = new VirtualList<{
			readonly id: string;
			expanded: boolean;
			readonly body: string;
		}>();
		Object.assign(list.style, { flexGrow: 1, flexBasis: 0, scrollbarWidth: "none" });

		const entries = Array.from({ length: 120 }, (_, i) => ({
			id: `msg-${i}`,
			expanded: false,
			body:
				i === 60
					? "ANCHOR-START words that wrap predictably across terminal widths one two three four five six seven eight nine ten eleven twelve"
					: `History item ${i} with variable length content ${"alpha beta gamma delta ".repeat((i % 4) + 1)}`.trim(),
		}));

		const boxByKey = new Map<string, { box: Box; detail: TextBlock }>();
		list.items = entries;
		list.itemKey = (item) => item.id;
		list.estimateHeight = () => 1;
		list.renderItem = (item) => {
			let entry = boxByKey.get(item.id);
			if (!entry) {
				const box = new Box();
				const title = new TextBlock(`[${item.id}] ${item.body}`);
				const detail = new TextBlock(Array.from({ length: 14 }, (_, r) => `  detail line ${r} of ${item.id}`).join("\n"));
				detail.hidden = !item.expanded;
				box.append(title, detail);
				entry = { box, detail };
				boxByKey.set(item.id, entry);
			} else {
				entry.detail.hidden = !item.expanded;
			}
			return entry.box;
		};
		document.root.append(list);

		list.scrollToIndex(60, { block: "start" });
		render(80, 12);
		assert.ok(render(80, 12)[0]?.startsWith("[msg-60] ANCHOR-START"));

		entries[58]!.expanded = true;
		boxByKey.get("msg-58")!.detail.hidden = false;
		entries[10]!.expanded = true;
		list.invalidateItem("msg-10");
		let screen = render(80, 12);
		assert.ok(screen[0]?.startsWith("[msg-60] ANCHOR-START"), `expected msg-60 at row 0 after expand, got: ${screen[0]}`);

		entries[58]!.expanded = false;
		boxByKey.get("msg-58")!.detail.hidden = true;
		screen = render(80, 12);
		assert.ok(screen[0]?.startsWith("[msg-60] ANCHOR-START"), `expected msg-60 at row 0 after collapse, got: ${screen[0]}`);

		screen = render(48, 12);
		assert.ok(screen[0]?.startsWith("[msg-60] ANCHOR-START"), `expected msg-60 at row 0 at width 48, got: ${screen[0]}`);
		screen = render(120, 12);
		assert.ok(screen[0]?.startsWith("[msg-60] ANCHOR-START"), `expected msg-60 at row 0 at width 120, got: ${screen[0]}`);
		screen = render(80, 12);
		assert.ok(screen[0]?.startsWith("[msg-60] ANCHOR-START"), `expected msg-60 at row 0 back at width 80, got: ${screen[0]}`);

		entries[60]!.expanded = true;
		boxByKey.get("msg-60")!.detail.hidden = false;
		list.scrollToIndex(60, { block: "start", offset: 8 });
		render(80, 12);
		const beforeNarrowOffset = list.scrollTop - list.getItemOffset(60);
		assert.strictEqual(beforeNarrowOffset, 8);
		const h80 = list.getItemHeight(60);
		render(48, 12);
		const h48 = list.getItemHeight(60);
		const expectedMapped48 = Math.min(h48 - 1, Math.round((8 * h48) / h80));
		assert.strictEqual(list.scrollTop - list.getItemOffset(60), expectedMapped48);
		entries[60]!.expanded = false;
		boxByKey.get("msg-60")!.detail.hidden = true;
		list.scrollToIndex(60, { block: "start" });
		render(80, 12);

		list.invalidateAll();
		list.scrollToIndex(55, { block: "start" });
		screen = render(80, 12);
		for (let step = 0; step < 22; step++) {
			const previousTopLine = screen[0]!;
			list.scrollTop -= 1;
			screen = render(80, 12);
			assert.strictEqual(
				screen[1],
				previousTopLine,
				`1-row upward scroll at step ${step} jumped instead of shifting down by 1 row`,
			);
		}
		list.scrollToIndex(60, { block: "start" });
		render(80, 12);

		list.items = entries.filter((e) => e.id !== "msg-60");
		screen = render(80, 12);
		assert.ok(screen[0]?.startsWith("[msg-61]"), `expected fallback to msg-61, got: ${screen[0]}`);

		list.scrollTop = 0;
		screen = render(80, 12);
		assert.strictEqual(list.scrollTop, 0);
		assert.ok(screen[0]?.startsWith("[msg-0]"), `expected msg-0 at scrollTop=0, got: ${screen[0]}`);
	});

	it("lands accurately on distant unmeasured variable-height items in one frame for scrollToIndex (start, center, end, nearest, and offset)", () => {
		const { document, render } = createDocumentHarness(40, 10);
		const list = new VirtualList<{ readonly id: number; readonly height: number }>();
		Object.assign(list.style, { flexGrow: 1, flexBasis: 0, scrollbarWidth: "none" });
		list.stickToBottom = true;

		const items = Array.from({ length: 500 }, (_, id) => ({ id, height: (id % 4) + 2 }));
		list.items = items;
		list.itemKey = (item) => item.id;
		list.estimateHeight = () => 1;
		list.renderItem = (item) =>
			new TextBlock(Array.from({ length: item.height }, (_, r) => `item-${item.id}-row-${r}`).join("\n"));
		document.root.append(list);
		render();

		list.scrollToIndex(203, { block: "start" });
		let screen = render();
		assert.strictEqual(screen[0], "item-203-row-0");
		assert.strictEqual(list.isAtBottom, false);

		list.scrollToIndex(203, { block: "start", offset: 3 });
		screen = render();
		assert.strictEqual(screen[0], "item-203-row-3");

		list.scrollToIndex(102, { block: "end" });
		screen = render();
		assert.strictEqual(screen[9], "item-102-row-3");

		list.scrollToIndex(350, { block: "center" });
		screen = render();
		assert.deepStrictEqual(screen.slice(3, 7), [
			"item-350-row-0",
			"item-350-row-1",
			"item-350-row-2",
			"item-350-row-3",
		]);

		const centeredTop = list.scrollTop;
		list.scrollToIndex(350, { block: "nearest" });
		render();
		assert.strictEqual(list.scrollTop, centeredTop);

		list.scrollToIndex(348, { block: "nearest" });
		screen = render();
		assert.strictEqual(screen[0], "item-348-row-0");

		list.scrollToIndex(355, { block: "nearest" });
		screen = render();
		const lastRowIdx = items[355]!.height - 1;
		assert.strictEqual(screen[9], `item-355-row-${lastRowIdx}`);
	});

	it("updates offscreen heights and search corpus on invalidateItem(key) and invalidateAll()", async () => {
		const tui = new TestTui(60, 12);
		const root = new Box();
		Object.assign(root.style, { flexGrow: 1, flexBasis: 0 });
		const list = new VirtualList<ChatItem>();
		Object.assign(list.style, { flexGrow: 1, flexBasis: 0 });
		list.stickToBottom = true;

		const items: ChatItem[] = Array.from({ length: 120 }, (_, i) => ({
			id: `k-${i}`,
			text: `message ${i} initial`,
		}));
		list.items = items;
		list.itemKey = (item) => item.id;
		list.estimateHeight = (item) => 1 + (item.extraLines ?? 0);
		list.renderItem = (item) => {
			const extra = item.extraLines
				? `\n${Array.from({ length: item.extraLines }, (_, r) => `extra ${r}`).join("\n")}`
				: "";
			return new TextBlock(`${item.text}${extra}`);
		};
		root.append(list);
		tui.host.setLayoutRoot(mountedRoot(root));
		tui.document.scrollingElement = list;
		await tui.start();
		await tui.draw();

		tui.host.openSearch("quartz");
		await tui.flush();
		assert.ok(tui.screen().some((line) => line.includes("No matches")));
		assert.strictEqual(list.getItemHeight(5), 1);
		const offsetBefore = list.getItemOffset(10);

		items[5]!.text = "message 5 has quartz token";
		items[5]!.extraLines = 3;
		list.invalidateItem("k-5");
		await tui.draw();

		assert.strictEqual(list.getItemHeight(5), 4);
		assert.strictEqual(list.getItemOffset(10), offsetBefore + 3);
		assert.ok(tui.screen().some((line) => line.includes("1/1")));

		items[12]!.text = "message 12 quartz second";
		items[25]!.text = "message 25 quartz third";
		list.invalidateAll();
		await tui.draw();
		assert.ok(tui.screen().some((line) => line.includes("3")));
		assert.ok(list.children.length < 60);
		tui.stop();
	});

	it("handles PageUp/PageDown/Home/End on native VirtualList while passing previousPrompt/nextPrompt through to DOM keydown", async () => {
		const tui = new TestTui(50, 12);
		const root = new Box();
		Object.assign(root.style, { flexGrow: 1, flexBasis: 0 });
		const list = new VirtualList<{ readonly id: number; readonly role: "user" | "assistant"; readonly text: string }>();
		Object.assign(list.style, { flexGrow: 1, flexBasis: 0, scrollbarWidth: "none" });
		list.stickToBottom = true;

		const composer = new TextArea();
		composer.style.height = 1;
		composer.autoFocus = true;

		const items = Array.from({ length: 80 }, (_, id) => ({
			id,
			role: (id % 4 === 0 ? "user" : "assistant") as "user" | "assistant",
			text: Array.from({ length: 3 }, (_, r) => `${id % 4 === 0 ? "PROMPT" : "REPLY"}-${id}-L${r}`).join("\n"),
		}));
		list.items = items;
		list.itemKey = (item) => item.id;
		list.estimateHeight = () => 1;
		list.renderItem = (item) => new TextBlock(item.text);

		const promptKeyEvents: string[] = [];
		root.addEventListener("keydown", (event) => {
			if (event.sequence === KEYS.previousPrompt || event.sequence === KEYS.nextPrompt) {
				const dir = event.sequence === KEYS.previousPrompt ? -1 : 1;
				promptKeyEvents.push(dir < 0 ? "prev" : "next");
				const currentIdx = list.indexAtOffset(list.scrollTop);
				if (dir < 0 && items[currentIdx]?.role === "user" && list.scrollTop > list.getItemOffset(currentIdx)) {
					list.scrollToIndex(currentIdx, { block: "start" });
					event.preventDefault();
					return;
				}
				for (let idx = currentIdx + dir; idx >= 0 && idx < items.length; idx += dir) {
					if (items[idx]!.role === "user") {
						list.scrollToIndex(idx, { block: "start" });
						event.preventDefault();
						return;
					}
				}
			}
		});

		root.append(list, composer);
		tui.host.setLayoutRoot(mountedRoot(root));
		tui.document.scrollingElement = list;
		await tui.start();
		await tui.draw();
		composer.focus();
		await tui.draw();

		assert.strictEqual(tui.screen()[0], "PROMPT-76-L1");
		assert.strictEqual(tui.screen()[10], "REPLY-79-L2");

		tui.terminal.sendInput(KEYS.pageUp);
		await tui.flush();
		assert.strictEqual(tui.host.isFollowingOutput, false);
		assert.strictEqual(tui.screen()[0], "REPLY-74-L0");

		tui.terminal.sendInput(KEYS.pageDown);
		await tui.flush();
		assert.strictEqual(tui.screen()[0], "PROMPT-76-L1");

		tui.terminal.sendInput(KEYS.top);
		await tui.flush();
		assert.strictEqual(tui.host.viewportTop, 0);
		assert.strictEqual(tui.screen()[0], "PROMPT-0-L0");

		tui.terminal.sendInput(KEYS.bottom);
		await tui.flush();
		assert.strictEqual(tui.host.isFollowingOutput, true);
		assert.strictEqual(tui.screen()[10], "REPLY-79-L2");

		tui.terminal.sendInput(KEYS.previousPrompt);
		await tui.flush();
		assert.deepStrictEqual(promptKeyEvents, ["prev"]);
		assert.strictEqual(tui.screen()[0], "PROMPT-76-L0");

		tui.terminal.sendInput(KEYS.previousPrompt);
		await tui.flush();
		assert.deepStrictEqual(promptKeyEvents, ["prev", "prev"]);
		assert.strictEqual(tui.screen()[0], "PROMPT-72-L0");

		tui.terminal.sendInput(KEYS.nextPrompt);
		await tui.flush();
		assert.deepStrictEqual(promptKeyEvents, ["prev", "prev", "next"]);
		assert.strictEqual(tui.screen()[0], "PROMPT-76-L0");

		// Batched prompt-jump keystrokes in a single stdin chunk advance scrollTop synchronously across multiple prompts
		tui.terminal.sendInput(KEYS.previousPrompt + KEYS.previousPrompt + KEYS.previousPrompt);
		await tui.flush();
		assert.strictEqual(tui.screen()[0], "PROMPT-64-L0");

		tui.stop();
		await tui.start();
		await tui.draw();
		assert.strictEqual(tui.document.scrollingElement, list);
		tui.stop();
	});

	it("searches 2,200+ virtualized messages via Ctrl+F, skips hidden blocks and borders/tables, highlights distant matches on frame 1, and stays O(viewport)", async () => {
		const tui = new TestTui(72, 16);
		const root = new Box();
		Object.assign(root.style, { flexGrow: 1, flexBasis: 0 });
		const list = new VirtualList<ChatItem>();
		Object.assign(list.style, { flexGrow: 1, flexBasis: 0 });
		list.stickToBottom = true;

		const items: ChatItem[] = Array.from({ length: 2_200 }, (_, i) => {
			if (i === 15) {
				return {
					id: `m-${i}`,
					text: "distant target sapphire-orb and sapphire-orb twice",
				};
			}
			if (i === 400) {
				return {
					id: `m-${i}`,
					text: "collapsed summary header",
					collapsed: true,
					detail: "hidden sapphire-orb inside collapsed block",
				};
			}
			if (i === 800) {
				return {
					id: `m-${i}`,
					text: "sapphire-orb",
					framed: true,
				};
			}
			if (i === 1_200) {
				return {
					id: `m-${i}`,
					text: "",
					markdownTable: "| colA | colB |\n| --- | --- |\n| crossLeft | crossRight |\n| cell sapphire-orb | ok |",
				};
			}
			if (i === 1_600) {
				return {
					id: `m-${i}`,
					text: `${"padding-words ".repeat(8)}cut-off-sapphire-orb`,
					nowrapEllipsis: true,
				};
			}
			if (i === 2_198) {
				return {
					id: `m-${i}`,
					text: "near bottom sapphire-orb visible",
				};
			}
			return {
				id: `m-${i}`,
				text: `ordinary transcript turn ${i} discussing layout pipelines`,
			};
		});

		list.items = items;
		list.itemKey = (item) => item.id;
		list.estimateHeight = () => 2;
		list.renderItem = (item) => buildMessageBox(item);
		root.append(list);
		tui.host.setLayoutRoot(mountedRoot(root));
		tui.document.scrollingElement = list;
		await tui.start();
		await tui.draw();
		assert.ok(list.children.length < 60);

		tui.host.openSearch("crossLeft crossRight");
		await tui.flush();
		assert.ok(tui.screen().some((line) => line.includes("No matches")));
		assert.ok(list.children.length < 60, `search must not mount offscreen items, got ${list.children.length}`);

		tui.host.openSearch("sapphire-orb");
		await tui.flush();
		assert.ok(tui.screen().some((line) => line.includes("5/5")), `expected 5/5 matches, screen:\n${tui.screen().join("\n")}`);
		assert.ok(list.children.length < 60);

		tui.terminal.sendInput(KEYS.down);
		await tui.flush();
		assert.ok(tui.screen().some((line) => line.includes("1/5")), `expected 1/5 after wrap, screen:\n${tui.screen().join("\n")}`);
		assert.ok(list.children.length < 60);

		const matchRow = tui.screen().findIndex((line) => line.includes("distant target sapphire-orb"));
		assert.ok(matchRow >= 0, `expected item 15 visible on screen, got:\n${tui.screen().join("\n")}`);
		const rowText = tui.screen()[matchRow]!;
		const firstCol = rowText.indexOf("sapphire-orb");
		const secondCol = rowText.indexOf("sapphire-orb", firstCol + 1);
		assert.ok(firstCol >= 0 && secondCol > firstCol);

		for (let c = firstCol; c < firstCol + "sapphire-orb".length; c++) {
			const cell = tui.cell(c, matchRow);
			assert.strictEqual(cell.inverse && cell.bold, true, `expected Bold+Inverse at col ${c} on first frame`);
		}
		for (let c = secondCol; c < secondCol + "sapphire-orb".length; c++) {
			const cell = tui.cell(c, matchRow);
			assert.strictEqual(cell.underline, true, `expected Underline on second match at col ${c} on first frame`);
		}

		list.scrollToIndex(800, { block: "center" });
		await tui.draw();
		const framedRow = tui.screen().findIndex((line) => line.includes("│sapphire-orb"));
		assert.ok(framedRow >= 0);
		const framedCol = tui.screen()[framedRow]!.indexOf("sapphire-orb");
		for (let c = framedCol; c < framedCol + "sapphire-orb".length; c++) {
			assert.strictEqual(tui.cell(c, framedRow).underline, true);
		}
		assert.ok(list.children.length < 60);
		tui.stop();
	});

	it("preserves clean copy across <= 64-item drag auto-scroll and lossless bounded-memory copy across > 100-item drag auto-scroll", async (t: TestContext) => {
		t.mock.timers.enable({ apis: ["setInterval"] });
		const copied: string[] = [];
		const tui = new TestTui(50, 10, {
			copySelection: async (text) => {
				copied.push(text);
				return true;
			},
		});
		const root = new Box();
		Object.assign(root.style, { flexGrow: 1, flexBasis: 0 });
		const list = new VirtualList<{ readonly id: number; readonly text: string }>();
		Object.assign(list.style, { flexGrow: 1, flexBasis: 0, userSelect: "contain", scrollbarWidth: "none" });

		const totalItems = 160;
		const items = Array.from({ length: totalItems }, (_, id) => ({
			id,
			text: `turn ${id} payload`,
		}));
		list.items = items;
		list.itemKey = (item) => item.id;
		list.estimateHeight = () => 2;
		list.renderItem = (item) => {
			const box = new Box();
			if (item.id > 0) box.style.paddingTop = 1;
			const row = new Box();
			row.style.flexDirection = "row";
			const bullet = new Span("❯ ");
			bullet.style.userSelect = "none";
			const block = new TextBlock();
			block.append(bullet, item.text);
			row.append(block);
			box.append(row);
			return box;
		};
		root.append(list);
		tui.host.setLayoutRoot(mountedRoot(root));
		tui.document.scrollingElement = list;
		await tui.start();
		await tui.draw();

		assert.strictEqual(tui.screen()[0], "❯ turn 0 payload");
		tui.terminal.sendInput(press(3, 1));
		tui.terminal.sendInput(drag(40, 10));
		await tui.draw();

		for (let step = 0; step < 43; step++) {
			t.mock.timers.tick(50);
		}
		await tui.draw();

		const endShortIdx = list.indexAtOffset(list.scrollTop + 9);
		assert.ok(endShortIdx >= 20 && endShortIdx <= 64, `expected short span in [20..64], got ${endShortIdx}`);
		assert.ok(list.children.length >= endShortIdx + 1);

		tui.terminal.sendInput(release(40, 10));
		await tui.draw();
		assert.strictEqual(copied.length, 1);
		const expectedShort = Array.from({ length: endShortIdx + 1 }, (_, i) => `turn ${i} payload`).join("\n\n");
		assert.strictEqual(copied[0], expectedShort);

		tui.terminal.sendInput(KEYS.escape);
		await tui.draw();
		assert.strictEqual(tui.host.hasActiveSelection(), false);
		assert.ok(list.children.length < 40, `expected offscreen pinned nodes released, got ${list.children.length}`);

		tui.host.scrollToTop();
		await tui.draw();
		assert.ok(tui.screen()[0]?.startsWith("❯ turn 0 payload"));

		tui.terminal.sendInput(press(3, 1));
		tui.terminal.sendInput(drag(40, 10));
		await tui.draw();

		for (let step = 0; step < 241; step++) {
			t.mock.timers.tick(50);
		}
		await tui.draw();

		const endLongIdx = list.indexAtOffset(list.scrollTop + 9);
		assert.ok(endLongIdx > 110, `expected long drag past item 110, got ${endLongIdx}`);
		assert.ok(
			list.children.length < 60,
			`expected O(viewport) children (< 60) during >100-item selection, got ${list.children.length}`,
		);
		assert.strictEqual(tui.host.hasActiveSelection(), true);

		tui.terminal.sendInput(release(40, 10));
		await tui.draw();

		assert.strictEqual(copied.length, 2);
		const expectedLong = Array.from({ length: endLongIdx + 1 }, (_, i) => `turn ${i} payload`).join("\n\n");
		assert.strictEqual(copied[1], expectedLong);
		assert.ok(list.children.length < 60, `expected O(viewport) children (< 60) after copy, got ${list.children.length}`);

		tui.stop();
	});

	it("detects in-place offscreen TextBlock mutations during search without invalidateItem and returns changed: false on unrelated layout ticks", async () => {
		const tui = new TestTui(60, 12);
		const root = new Box();
		Object.assign(root.style, { flexDirection: "column", flexGrow: 1, flexBasis: 0 });
		const list = new VirtualList<{ readonly id: string; readonly root: Box; readonly block: TextBlock }>();
		Object.assign(list.style, { flexGrow: 1, flexBasis: 0, scrollbarWidth: "auto" });
		list.stickToBottom = true;

		const statusFooter = new TextBlock("spinner tick 0");
		statusFooter.style.height = 1;

		let renderCount = 0;
		const seenClientWidths: number[] = [];
		const items = Array.from({ length: 150 }, (_, i) => {
			const box = new Box();
			const block = new TextBlock(`turn ${i} steady text`);
			box.append(block);
			return { id: `item-${i}`, root: box, block };
		});

		list.items = items;
		list.itemKey = (item) => item.id;
		list.estimateHeight = () => 1;
		list.renderItem = (item) => {
			renderCount++;
			seenClientWidths.push(list.clientWidth);
			return item.root;
		};
		root.append(list, statusFooter);
		tui.host.setLayoutRoot(mountedRoot(root));
		tui.document.scrollingElement = list;
		await tui.start();
		await tui.draw();

		assert.ok(seenClientWidths.length > 0 && seenClientWidths.every((w) => w === 59));
		assert.strictEqual(items[5]!.root.isConnected, false);

		const rendersBeforeSameAssign = renderCount;
		list.items = items;
		await tui.draw();
		assert.strictEqual(renderCount, rendersBeforeSameAssign);

		let contentLayouts = 1;
		const index = new ElementSearchIndex(tui.document, () => contentLayouts);
		const first = index.search(undefined, "steady");
		assert.ok(first);
		assert.strictEqual(first.changed, true);
		assert.strictEqual(first.matches.length, 150);

		statusFooter.textContent = "spinner tick 1";
		await tui.draw();
		contentLayouts++;
		const unchangedOnFooterTick = index.search(undefined, "steady");
		assert.ok(unchangedOnFooterTick);
		assert.strictEqual(unchangedOnFooterTick.changed, false);
		assert.strictEqual(unchangedOnFooterTick.matches.length, 150);

		tui.host.openSearch("emerald-flare");
		await tui.flush();
		assert.ok(tui.screen().some((line) => line.includes("No matches")));

		items[5]!.block.textContent = "turn 5 mutated in-place emerald-flare\nextra line A\nextra line B";
		statusFooter.textContent = "spinner tick 2";
		await tui.draw();

		assert.strictEqual(items[5]!.root.isConnected, false);
		assert.strictEqual(list.getItemHeight(5), 3);
		assert.ok(
			tui.screen().some((line) => line.includes("1/1")),
			`expected 1/1 match after in-place offscreen TextBlock mutation, got:\n${tui.screen().join("\n")}`,
		);

		contentLayouts++;
		const directSearch = index.search(undefined, "emerald-flare");
		assert.ok(directSearch);
		assert.strictEqual(directSearch.changed, true);
		assert.strictEqual(directSearch.matches.length, 1);

		seenClientWidths.length = 0;
		tui.terminal.resize(80, 12);
		await tui.draw();
		assert.ok(seenClientWidths.length > 0 && seenClientWidths.every((w) => w === 79));

		const focusInput = new Input();
		items[149]!.root.append(focusInput);
		await tui.draw();
		focusInput.focus();
		assert.strictEqual(tui.document.activeElement, focusInput);

		const replacementBox = new Box();
		replacementBox.append(new TextBlock("turn 149 replaced"));
		list.renderItem = (item) => (item.id === "item-149" ? replacementBox : item.root);
		await tui.draw();
		assert.strictEqual(tui.document.activeElement, null);

		tui.stop();
	});

	it("honors explicit scrollTop while dirty with stickToBottom and unmeasured leading items", async () => {
		const tui = new TestTui(40, 10);
		const list = new VirtualList<{ readonly id: string; readonly lines: number }>();
		Object.assign(list.style, { flexGrow: 1, flexBasis: 0, minHeight: 0 });
		list.stickToBottom = true;
		list.itemKey = (item) => item.id;
		list.estimateHeight = () => 2;
		const boxes = new Map<string, Box>();
		list.renderItem = (item) => {
			let box = boxes.get(item.id);
			if (!box) {
				box = new Box();
				box.append(
					new TextBlock(
						Array.from({ length: item.lines }, (_, i) => `${item.id} row ${String(i)}`).join("\n"),
					),
				);
				boxes.set(item.id, box);
			}
			return box;
		};
		list.items = [
			{ id: "lead", lines: 14 },
			{ id: "middle", lines: 8 },
			{ id: "tail", lines: 30 },
		];
		tui.host.setLayoutRoot(mountedRoot(list));
		tui.document.scrollingElement = list;
		await tui.start();
		await tui.draw();

		// Dirty a mounted child, then scroll to an explicit top offset before layout runs.
		boxes.get("tail")!.style.paddingBottom = 1;
		list.scrollTop = 0;
		await tui.draw();
		assert.strictEqual(list.scrollTop, 0);
		assert.ok(tui.screen()[0]?.includes("lead row 0"));

		// Reset to bottom with an unmeasured leading item, then jump to scrollTop = 10.
		list.invalidateAll();
		list.scrollToBottom();
		await tui.draw();
		boxes.get("tail")!.style.paddingBottom = 0;
		list.scrollTop = 10;
		await tui.draw();
		assert.strictEqual(list.scrollTop, 10);
		assert.ok(tui.screen()[0]?.includes("lead row 10"));

		tui.stop();
	});

	it("preserves > 64-item selections scrolled completely above or below the viewport, clears hover on virtual unmount, and converges under 20x height overestimation", async (t: TestContext) => {
		t.mock.timers.enable({ apis: ["setInterval"] });
		const copied: string[] = [];
		const tui = new TestTui(50, 10, {
			copyOnSelect: false,
			copySelection: async (text) => {
				copied.push(text);
				return true;
			},
		});
		const root = new Box();
		Object.assign(root.style, { flexGrow: 1, flexBasis: 0 });
		const list = new VirtualList<{ readonly id: number; readonly box: Box; readonly block: TextBlock }>();
		Object.assign(list.style, { flexGrow: 1, flexBasis: 0, scrollbarWidth: "none" });
		list.stickToBottom = true;
		list.overscan = 4;

		const hoverState = new Map<number, boolean>();
		const items = Array.from({ length: 220 }, (_, id) => {
			const box = new Box();
			const block = new TextBlock(`row-${id}-content`);
			box.append(block);
			box.addEventListener("pointerenter", () => {
				hoverState.set(id, true);
				box.style.backgroundColor = { kind: "rgb", r: 40, g: 80, b: 120 };
			});
			box.addEventListener("pointerleave", () => {
				hoverState.set(id, false);
				box.style.backgroundColor = undefined;
			});
			return { id, box, block };
		});

		list.items = items;
		list.itemKey = (item) => item.id;
		// 20x height overestimation (actual height is 1)
		list.estimateHeight = () => 20;
		list.renderItem = (item) => item.box;
		root.append(list);
		tui.host.setLayoutRoot(mountedRoot(root));
		tui.document.scrollingElement = list;
		await tui.start();
		await tui.draw();

		// Verify 20x height overestimation converged completely on frame 1 with all 10 viewport rows populated
		assert.strictEqual(list.isAtBottom, true);
		for (let r = 0; r < 10; r++) {
			assert.strictEqual(tui.screen()[r], `row-${210 + r}-content`);
		}

		// Hover row 210, then wheel up 40 rows so row 210 unmounts offscreen; pointerleave must clear its hover style
		tui.terminal.sendInput("\x1b[<35;5;1M"); // move(4, 0) -> row 210
		await tui.draw();
		assert.strictEqual(hoverState.get(210), true);
		assert.ok(items[210]!.box.style.backgroundColor !== undefined);

		list.scrollToIndex(0, { block: "start" });
		await tui.draw();
		assert.strictEqual(items[210]!.box.isConnected, false);
		assert.strictEqual(hoverState.get(210), false);
		assert.strictEqual(items[210]!.box.style.backgroundColor, undefined);

		// Move pointer off row 0, scroll back to bottom, and confirm row 210 remounts with clean undefined background
		tui.terminal.sendInput("\x1b[<35;5;10M");
		list.scrollToBottom();
		await tui.draw();
		assert.strictEqual(items[210]!.box.isConnected, true);
		assert.strictEqual(items[210]!.box.style.backgroundColor, undefined);

		// Select > 64 items near top (items 0..80), then scroll all the way to bottom (items 210..219)
		// so BOTH selection endpoints (0 and 80) sit completely ABOVE winStart!
		list.scrollToIndex(0, { block: "start" });
		await tui.draw();
		tui.terminal.sendInput(press(1, 1));
		tui.terminal.sendInput(drag(20, 10));
		await tui.draw();
		for (let step = 0; step < 80; step++) {
			t.mock.timers.tick(50);
		}
		await tui.draw();
		const upperMaxIdx = list.indexAtOffset(list.scrollTop + 9);
		assert.ok(upperMaxIdx >= 70 && upperMaxIdx < 160, `expected > 64 span, got 0..${upperMaxIdx}`);
		tui.terminal.sendInput(release(20, 10));
		await tui.draw();
		assert.strictEqual(tui.host.hasActiveSelection(), true);

		// Scroll down to bottom so winStart > upperMaxIdx (entire selection is offscreen above!)
		list.scrollToIndex(210, { block: "start" });
		await tui.draw();
		assert.strictEqual(tui.host.hasActiveSelection(), true, "selection completely above viewport must stay attached");
		assert.strictEqual(items[0]!.box.isConnected, true);
		assert.strictEqual(items[upperMaxIdx]!.box.isConnected, true);
		// Verify strictly ascending index order in list.children
		let prevChildIdx = -1;
		for (const child of list.children) {
			const idx = items.findIndex((it) => it.box === child);
			assert.ok(idx > prevChildIdx, `children must stay sorted ascending: ${idx} after ${prevChildIdx}`);
			prevChildIdx = idx;
		}
		// Copy while entire > 64 selection is offscreen above
		assert.strictEqual(await tui.host.copyActiveSelectionToClipboard(), true);
		assert.strictEqual(copied.length, 1);
		assert.strictEqual(
			copied[0],
			Array.from({ length: upperMaxIdx + 1 }, (_, i) => `row-${i}-content`).join("\n"),
		);

		// Clear selection, then create a > 64 selection near bottom (items 120..219) and scroll to top (0..9)
		// so BOTH selection endpoints sit completely BELOW winEnd!
		tui.terminal.sendInput(KEYS.escape);
		await tui.draw();
		assert.strictEqual(tui.host.hasActiveSelection(), false);

		list.scrollToIndex(120, { block: "start" });
		await tui.draw();
		tui.terminal.sendInput(press(1, 1));
		tui.terminal.sendInput(drag(20, 10));
		await tui.draw();
		for (let step = 0; step < 110; step++) {
			t.mock.timers.tick(50);
		}
		await tui.draw();
		const lowerEndIdx = list.indexAtOffset(list.scrollTop + 9);
		assert.ok(lowerEndIdx - 120 > 64, `expected > 64 span near bottom, got 120..${lowerEndIdx}`);
		tui.terminal.sendInput(release(20, 10));
		await tui.draw();
		assert.strictEqual(tui.host.hasActiveSelection(), true);

		// Scroll back to 0 so entire 120..lowerEndIdx selection is completely below winEnd!
		list.scrollToIndex(0, { block: "start" });
		await tui.draw();
		assert.strictEqual(tui.host.hasActiveSelection(), true, "selection completely below viewport must stay attached");
		assert.strictEqual(items[120]!.box.isConnected, true);
		assert.strictEqual(items[lowerEndIdx]!.box.isConnected, true);
		prevChildIdx = -1;
		for (const child of list.children) {
			const idx = items.findIndex((it) => it.box === child);
			assert.ok(idx > prevChildIdx, `children must stay sorted ascending: ${idx} after ${prevChildIdx}`);
			prevChildIdx = idx;
		}
		assert.strictEqual(await tui.host.copyActiveSelectionToClipboard(), true);
		assert.strictEqual(copied.length, 2);
		assert.strictEqual(
			copied[1],
			Array.from({ length: lowerEndIdx - 120 + 1 }, (_, i) => `row-${120 + i}-content`).join("\n"),
		);

		tui.stop();
	});
});
