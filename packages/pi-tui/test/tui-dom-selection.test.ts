import assert from "node:assert";
import { after, before, describe, it } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { ScrollView as LegacyScrollView, type ScrollViewOptions } from "../src/components/scroll-view.ts";
import { Markdown } from "../src/components/markdown.ts";
import { VStack } from "../src/components/v-stack.ts";
import { AnsiComponentElement, DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { Dialog } from "../src/dom/dialog.ts";
import {
	Box,
	type BoxStyle,
	type Element,
	ensureExtras,
	layoutSymbol,
	ScrollView,
	type UserSelect,
} from "../src/dom/element.ts";
import { setLegacyUserSelect } from "../src/dom/legacy-bridge.ts";
import { Popover } from "../src/dom/popover.ts";
import { Span, TextBlock } from "../src/dom/text.ts";
import { MAX_HYPERLINK_URL_LENGTH, resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import type { Component } from "../src/tui.ts";
import { visibleWidth } from "../src/utils.ts";
import { defaultMarkdownTheme } from "./test-themes.ts";
import { TestTui } from "./test-tui.ts";

type Cell = readonly [x: number, y: number];

const press = ([x, y]: Cell) => `\x1b[<0;${x + 1};${y + 1}M`;
const drag = ([x, y]: Cell) => `\x1b[<32;${x + 1};${y + 1}M`;
const release = ([x, y]: Cell) => `\x1b[<0;${x + 1};${y + 1}m`;
const move = ([x, y]: Cell) => `\x1b[<35;${x + 1};${y + 1}M`;
const wheel = (direction: "up" | "down", [x, y]: Cell) => `\x1b[<${direction === "up" ? 64 : 65};${x + 1};${y + 1}M`;

function block(...content: (string | Span)[]): TextBlock {
	const element = new TextBlock();
	element.append(...content);
	return element;
}

function link(text: string, href: string): Span {
	const span = new Span(text);
	span.href = href;
	return span;
}

function unselectable(text: string): Span {
	const span = new Span(text);
	span.style.userSelect = "none";
	return span;
}

function box(style: BoxStyle, ...children: Element[]): Box {
	const element = new Box();
	Object.assign(element.style, style);
	element.append(...children);
	return element;
}

function grow<T extends Element>(element: T): T {
	Object.assign(element.style, { flexGrow: 1, flexShrink: 1, flexBasis: 0 });
	return element;
}

function decoration(text: string, width = Math.max(...text.split("\n").map((line) => visibleWidth(line)))): TextBlock {
	const element = new TextBlock(text);
	Object.assign(element.style, { width, flexShrink: 0, userSelect: "none", pointerEvents: "none" });
	return element;
}

function userMessage(text: string): Box {
	return box({ flexDirection: "row", paddingLeft: 1 }, decoration("❯ "), grow(block(text)));
}

function assistantMessage(...content: Element[]): Box {
	return box({ flexDirection: "row", paddingLeft: 1, paddingTop: 1 }, decoration("● "), grow(box({}, ...content)));
}

function list(...items: (readonly [marker: string, ...content: Element[]])[]): Box {
	return box(
		{},
		...items.map(([marker, ...content]) => box({ flexDirection: "row" }, decoration(marker), grow(box({}, ...content)))),
	);
}

function codeBlock(language: string, lines: readonly string[]): Box {
	const code = new TextBlock();
	lines.forEach((line, index) => {
		const margin = unselectable("  ");
		margin.style.pointerEvents = "none";
		code.append(...(index > 0 ? ["\n"] : []), margin, line);
	});
	return box({}, decoration(`\`\`\`${language}`), code, decoration("```"));
}

function table(widths: readonly number[], rows: readonly (readonly string[])[], heights: readonly number[]): Box {
	const border = (left: string, middle: string, right: string) =>
		decoration(left + widths.map((width) => "─".repeat(width + 2)).join(middle) + right);
	const edge = (text: string, height: number) => decoration(Array.from({ length: height }, () => text).join("\n"));
	const children: Element[] = [border("┌", "┬", "┐")];
	rows.forEach((cells, index) => {
		if (index > 0) children.push(border("├", "┼", "┤"));
		const row = box({ flexDirection: "row" });
		cells.forEach((cell, column) => {
			row.append(edge(column === 0 ? "│ " : " │ ", heights[index]!));
			const text = block(cell);
			Object.assign(text.style, { width: widths[column], flexShrink: 0 });
			row.append(text);
		});
		row.append(edge(" │", heights[index]!));
		children.push(row);
	});
	children.push(border("└", "┴", "┘"));
	return box({}, ...children);
}

function quote(...content: Element[]): Box {
	return box({ borderLeftStyle: "solid", paddingLeft: 1 }, ...content);
}

function legacy(lines: readonly string[]): AnsiComponentElement {
	return new AnsiComponentElement({ render: () => lines, invalidate: () => {} });
}

function spacer(): Box {
	return box({ height: 1 });
}

function contained(...children: Element[]): Box {
	return box({ userSelect: "contain" }, ...children);
}

function step(mark: string, label: TextBlock): Box {
	return box({ flexDirection: "row", paddingLeft: 2 }, decoration(`${mark} `), grow(label));
}

async function showProgress(screen: Screen): Promise<{ list: Box; steps: Box[]; copying: TextBlock }> {
	const copying = block("Copying files");
	const steps = [step("✓", block("Checked repo")), step("✓", block("Created worktree")), step("⠋", copying)];
	const list = box({}, ...steps);
	const title = box({ flexDirection: "row" }, decoration("● "), grow(block("Creating worktree demo")));
	const rows = await screen.show(block("first message"), title, list, block("next message"));
	assert.deepStrictEqual(rows.slice(0, 6), [
		"first message",
		"● Creating worktree demo",
		"  ✓ Checked repo",
		"  ✓ Created worktree",
		"  ⠋ Copying files",
		"next message",
	]);
	return { list, steps, copying };
}

function lineTexts(from: number, to: number): string[] {
	return Array.from({ length: to - from + 1 }, (_, index) => `line ${from + index}`);
}

function mounted(root: Box): DomComponent {
	return { [DOM_ELEMENT]: () => root, render: () => [], invalidate: () => {} };
}

class Screen {
	readonly tui: TestTui;
	readonly copied: string[] = [];
	readonly opened: string[] = [];
	readonly root = new Box();

	constructor(columns: number, rows: number) {
		this.tui = new TestTui(columns, rows, {
			copySelection: async (text) => {
				this.copied.push(text);
				return true;
			},
			openUrl: (url) => this.opened.push(url),
		});
	}

	async show(...elements: Element[]): Promise<string[]> {
		this.root.append(...elements);
		this.tui.host.setLayoutRoot(new LegacyScrollView(mounted(this.root), { primary: true, scrollbar: "hidden" }));
		await this.tui.start();
		return this.tui.draw();
	}

	async input(...sequences: string[]): Promise<void> {
		for (const data of sequences) this.tui.terminal.sendInput(data);
		await this.tui.draw();
	}

	async select(from: Cell, to: Cell): Promise<string | undefined> {
		const copies = this.copied.length;
		await this.input(press(from), drag(to), release(to));
		return this.copied.length > copies ? this.copied.at(-1) : undefined;
	}

	async click(cell: Cell, times = 1): Promise<string | undefined> {
		const copies = this.copied.length;
		for (let click = 0; click < times; click++) await this.input(press(cell), release(cell));
		return this.copied.length > copies ? this.copied.at(-1) : undefined;
	}

	async copy(): Promise<string | undefined> {
		const copies = this.copied.length;
		await this.tui.host.copyActiveSelectionToClipboard();
		return this.copied.length > copies ? this.copied.at(-1) : undefined;
	}

	highlighted(): string[] {
		const { columns, rows } = this.tui.terminal;
		return Array.from({ length: rows }, (_, y) =>
			Array.from({ length: columns }, (_, x) => this.tui.cell(x, y))
				.filter((cell) => cell.inverse)
				.map((cell) => cell.chars)
				.join(""),
		);
	}

	stop(): void {
		this.tui.stop();
	}
}

async function showScrollView(
	screen: Screen,
	options: ScrollViewOptions,
	userSelect?: UserSelect,
): Promise<LegacyScrollView> {
	const view = new LegacyScrollView(mounted(box({}, ...lineTexts(1, 20).map((text) => block(text)))), options);
	if (userSelect !== undefined) setLegacyUserSelect(view, userSelect);
	screen.tui.host.setLayoutRoot(
		new VStack([
			{ component: mounted(box({}, block("question"))), shrink: 0 },
			{ component: view, basis: 0, grow: 1 },
			{ component: mounted(box({}, block("footer"))), shrink: 0 },
		]),
	);
	await screen.tui.start();
	await screen.tui.draw();
	return view;
}

const MERMAID = [
	"┌─ Mermaid ──────────────────────┐",
	"│  [Box] --> [TextBlock]         │",
	"└────────────────────────────────┘",
];

describe("TuiDomScreen text selection", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("copies messages without their markers, joining soft-wrapped lines and keeping a blank line between them", async () => {
		const screen = new Screen(40, 8);
		try {
			const answer = block(
				"检查完毕。当剩余 1 列放不下宽字符时，引擎会提前折行，详情见 ",
				link("Moonshot 文档", "https://example.com/docs"),
				"中的边界说明。",
			);
			assert.deepStrictEqual((await screen.show(
				userMessage("请帮我检查 parseAnsiLine 在遇到超宽中日韩字符与 👨‍👩‍👧‍👦 链接时的折行行为"),
				assistantMessage(answer),
			)).slice(0, 6), [
				" ❯ 请帮我检查 parseAnsiLine 在遇到超宽中",
				"   日韩字符与 👨‍👩‍👧‍👦 链接时的折行行为",
				"",
				" ● 检查完毕。当剩余 1 列放不下宽字符时，",
				"   引擎会提前折行，详情见 Moonshot 文档",
				"   中的边界说明。",
			]);

			assert.strictEqual(
				await screen.select([0, 0], [39, 5]),
				"请帮我检查 parseAnsiLine 在遇到超宽中日韩字符与 👨‍👩‍👧‍👦 链接时的折行行为\n\n" +
					"检查完毕。当剩余 1 列放不下宽字符时，引擎会提前折行，详情见 Moonshot 文档中的边界说明。",
			);
			assert.deepStrictEqual(screen.highlighted().slice(0, 6), [
				"请帮我检查 parseAnsiLine 在遇到超宽中",
				"日韩字符与 👨‍👩‍👧‍👦 链接时的折行行为",
				"",
				"检查完毕。当剩余 1 列放不下宽字符时，",
				"引擎会提前折行，详情见 Moonshot 文档",
				"中的边界说明。",
			]);
		} finally {
			screen.stop();
		}
	});

	it("copies Markdown lists across items with normalized prefixes and indentation, while keeping single-item selections plain", async () => {
		const screen = new Screen(40, 10);
		try {
			const markdown = new Markdown(
				[
					"* 第一项很长所以在四十列宽度下发生了软折行",
					"+ [x] 已完成的子任务",
					"  1. 嵌套编号第一条",
					"  2. 嵌套编号第二条",
					"  - [ ] 待办子任务",
					"",
					"3. 第三步执行 `pnpm test`",
					"4. 第四步检查结果",
				].join("\n"),
				0,
				0,
				{
					...defaultMarkdownTheme,
					listBullet: (bullet) => bullet.replace(/^- /, "• "),
				},
			);
			assert.deepStrictEqual(await screen.show(assistantMessage(markdown[DOM_ELEMENT]())), [
				"",
				" ● • 第一项很长所以在四十列宽度下发生了",
				"     软折行",
				"   • [x] 已完成的子任务",
				"       1. 嵌套编号第一条",
				"       2. 嵌套编号第二条",
				"       • [ ] 待办子任务",
				"",
				"   3. 第三步执行 pnpm test",
				"   4. 第四步检查结果",
			]);

			assert.strictEqual(
				await screen.select([0, 0], [39, 9]),
				[
					"- 第一项很长所以在四十列宽度下发生了软折行",
					"- [x] 已完成的子任务",
					"  1. 嵌套编号第一条",
					"  2. 嵌套编号第二条",
					"  - [ ] 待办子任务",
					"",
					"3. 第三步执行 pnpm test",
					"4. 第四步检查结果",
				].join("\n"),
			);
			assert.deepStrictEqual(screen.highlighted(), [
				"",
				"第一项很长所以在四十列宽度下发生了",
				"软折行",
				"已完成的子任务",
				"嵌套编号第一条",
				"嵌套编号第二条",
				"待办子任务",
				"",
				"第三步执行 pnpm test",
				"第四步检查结果",
			]);

			assert.strictEqual(await screen.select([17, 8], [25, 8]), "pnpm test");
			assert.strictEqual(await screen.click([19, 8], 2), "pnpm");
			assert.strictEqual(await screen.click([24, 8], 3), "第三步执行 pnpm test");
			assert.strictEqual(await screen.select([6, 8], [4, 9]), "第三步执行 pnpm test");
			assert.strictEqual(await screen.select([9, 6], [0, 7]), "待办子任务");

			assert.strictEqual(
				await screen.select([5, 2], [39, 3]),
				"软折行\n- [x] 已完成的子任务",
			);
		} finally {
			screen.stop();
		}
	});

	it("preserves prefixes on tight task lists, aligns nested indentation under ordered parents, and skips prefixes within one item", async () => {
		const screen = new Screen(40, 18);
		try {
			const tasks = new Markdown(["- [x] Tight task one", "- [ ] Tight task two"].join("\n"), 0, 0, defaultMarkdownTheme);
			const ordered = new Markdown(
				[
					"9. Step nine",
					"   - Nested under nine",
					"10. Step ten",
					"    - [x] Nested under ten",
					"",
					"- > Quoted first",
					"  >",
					"  > Quoted second",
					"- Final item",
				].join("\n"),
				0,
				0,
				defaultMarkdownTheme,
			);
			const containFooter = new Box();
			containFooter.style.userSelect = "contain";
			containFooter.append(new TextBlock("Contained footer"));

			const spacer = new Box();
			spacer.style.height = 1;
			const root = new Box();
			root.append(tasks[DOM_ELEMENT](), spacer, ordered[DOM_ELEMENT](), containFooter);
			assert.deepStrictEqual((await screen.show(root)).slice(0, 13), [
				"- [x] Tight task one",
				"- [ ] Tight task two",
				"",
				"9. Step nine",
				"    - Nested under nine",
				"10. Step ten",
				"    - [x] Nested under ten",
				"",
				"- │ Quoted first",
				"  │",
				"  │ Quoted second",
				"- Final item",
				"Contained footer",
			]);

			assert.strictEqual(await screen.select([0, 0], [39, 1]), "- [x] Tight task one\n- [ ] Tight task two");
			assert.strictEqual(
				await screen.select([0, 3], [39, 6]),
				["9. Step nine", "   - Nested under nine", "10. Step ten", "    - [x] Nested under ten"].join("\n"),
			);
			assert.strictEqual(await screen.select([4, 8], [39, 10]), "Quoted first\n\nQuoted second");
			assert.strictEqual(await screen.select([4, 10], [39, 11]), "Quoted second\n- Final item");
			assert.strictEqual(await screen.select([16, 8], [39, 11]), "Quoted second\n- Final item");
			assert.strictEqual(await screen.select([2, 11], [10, 12]), "Final item");
		} finally {
			screen.stop();
		}
	});

	it("puts a box's copy prefix only before text from that box", async () => {
		const screen = new Screen(20, 4);
		try {
			const quoted = new Box();
			ensureExtras(quoted[layoutSymbol]).copyPrefix = "> ";
			quoted.append(block("Quoted"));
			const blank = new Box();
			ensureExtras(blank[layoutSymbol]).copyPrefix = "> ";
			blank.append(block(unselectable("•")));
			assert.deepStrictEqual(await screen.show(block("Before"), quoted, blank, block("After")), [
				"Before",
				"Quoted",
				"•",
				"After",
			]);
			assert.strictEqual(await screen.select([0, 0], [19, 3]), "Before\n> Quoted\nAfter");
			assert.strictEqual(await screen.select([0, 1], [19, 3]), "> Quoted\nAfter");
			assert.strictEqual(await screen.select([0, 1], [19, 1]), "Quoted");
		} finally {
			screen.stop();
		}
	});

	it("selects, highlights and copies the text of absolutely positioned elements in tree order, unless it is set to userSelect none", async () => {
		const screen = new Screen(20, 3);
		try {
			const badge = block("badge");
			Object.assign(badge.style, { position: "absolute", top: 0, left: 10 });
			const frame = box({}, block("before"), badge, block("after"));
			assert.deepStrictEqual(await screen.show(frame), ["before    badge", "after", ""]);
			assert.strictEqual(await screen.select([0, 0], [19, 1]), "before\nbadge\nafter");
			assert.deepStrictEqual(screen.highlighted(), ["beforebadge", "after", ""]);
			assert.strictEqual(await screen.select([11, 0], [13, 0]), "adg");

			badge.style.userSelect = "none";
			assert.strictEqual(await screen.select([0, 0], [19, 1]), "before\nafter");
			assert.deepStrictEqual(screen.highlighted(), ["before", "after", ""]);
		} finally {
			screen.stop();
		}
	});

	it("highlights none of the selected text that an absolutely positioned element paints over, and still copies it", async () => {
		const screen = new Screen(20, 3);
		try {
			const label = block("[x]");
			Object.assign(label.style, { position: "absolute", top: 0, left: 6, userSelect: "none" });
			const frame = box({}, block("first line"), block("second line"), label);
			assert.deepStrictEqual(await screen.show(frame), ["first [x]e", "second line", ""]);
			assert.strictEqual(await screen.select([0, 0], [19, 1]), "first line\nsecond line");
			assert.deepStrictEqual(screen.highlighted(), ["first e", "second line", ""]);
		} finally {
			screen.stop();
		}
	});

	it("leaves the covered text unhighlighted by a selection that starts after frames without one, wherever the cover moved", async () => {
		const screen = new Screen(20, 3);
		try {
			const label = block("[x]");
			Object.assign(label.style, { position: "absolute", top: 0, left: 6, userSelect: "none" });
			const frame = box({}, block("first line"), block("second line"), label);
			await screen.show(frame);
			assert.deepStrictEqual(await screen.tui.draw(), ["first [x]e", "second line", ""]);
			assert.strictEqual(await screen.select([0, 0], [19, 1]), "first line\nsecond line");
			assert.deepStrictEqual(screen.highlighted(), ["first e", "second line", ""]);

			await screen.click([0, 2]);
			assert.strictEqual(screen.tui.host.hasActiveSelection(), false);
			label.style.left = 2;
			assert.deepStrictEqual(await screen.tui.draw(), ["fi[x] line", "second line", ""]);
			assert.deepStrictEqual(screen.highlighted(), ["", "", ""]);
			assert.strictEqual(await screen.select([0, 0], [19, 1]), "first line\nsecond line");
			assert.deepStrictEqual(screen.highlighted(), ["fi line", "second line", ""]);
		} finally {
			screen.stop();
		}
	});

	it("copies the rows a lineClamp hides with the rest of a selection across its block", async () => {
		const screen = new Screen(20, 3);
		try {
			const command = block("npm test\nnpm run lint");
			command.style.lineClamp = 1;
			assert.deepStrictEqual(await screen.show(block("before"), command, block("after")), [
				"before",
				"npm test…",
				"after",
			]);
			assert.strictEqual(await screen.select([0, 0], [2, 2]), "before\nnpm test\nnpm run lint\naft");
			assert.deepStrictEqual(screen.highlighted(), ["before", "npm test", "aft"]);
		} finally {
			screen.stop();
		}
	});

	it("takes the text a lineClamp hides into a selection that reaches its ellipsis, and leaves the ellipsis unlit", async () => {
		const screen = new Screen(20, 3);
		try {
			const command = block("npm test\nnpm run lint");
			command.style.lineClamp = 1;
			const cut = block("abcdefgh\nnext");
			Object.assign(cut.style, { width: 6, lineClamp: 1 });
			assert.deepStrictEqual(await screen.show(command, cut), ["npm test…", "abcde…", ""]);
			assert.strictEqual(await screen.select([0, 0], [7, 0]), "npm test");
			assert.strictEqual(await screen.select([0, 0], [8, 0]), "npm test\nnpm run lint");
			assert.deepStrictEqual(screen.highlighted(), ["npm test", "", ""]);
			assert.strictEqual(await screen.select([0, 0], [19, 0]), "npm test\nnpm run lint");
			assert.strictEqual(await screen.select([0, 1], [4, 1]), "abcde");
			assert.strictEqual(await screen.select([0, 1], [5, 1]), "abcdefgh\nnext");
			assert.deepStrictEqual(screen.highlighted(), ["", "abcde", ""]);
		} finally {
			screen.stop();
		}
	});

	it("takes the rest of a row that textOverflow cuts into a selection that reaches its ellipsis, and leaves the ellipsis unlit, as a lineClamp does", async () => {
		const screen = new Screen(20, 3);
		try {
			const cut = block("hello wide world\nsecond line");
			Object.assign(cut.style, { width: 8, flexShrink: 0, textWrap: "nowrap", textOverflow: "ellipsis" });
			assert.deepStrictEqual(await screen.show(cut, block("next")), ["hello w…", "second …", "next"]);
			assert.strictEqual(await screen.select([0, 0], [6, 0]), "hello w");
			assert.strictEqual(await screen.select([0, 0], [7, 0]), "hello wide world");
			assert.deepStrictEqual(screen.highlighted(), ["hello w", "", ""]);
			assert.strictEqual(await screen.select([7, 0], [3, 1]), "ide world\nseco");
			assert.deepStrictEqual(screen.highlighted(), ["", "seco", ""]);
		} finally {
			screen.stop();
		}
	});

	it("selects the text of an element moved by its insets where the element shows", async () => {
		const screen = new Screen(20, 3);
		try {
			const moved = block("moved");
			moved.style.left = 4;
			assert.deepStrictEqual(await screen.show(block("first"), moved, block("last")), ["first", "    moved", "last"]);
			assert.strictEqual(await screen.select([4, 1], [8, 1]), "moved");
			assert.deepStrictEqual(screen.highlighted(), ["", "moved", ""]);
		} finally {
			screen.stop();
		}
	});

	it("leaves text set to userSelect none on a border out of what it highlights and copies", async () => {
		const screen = new Screen(20, 5);
		try {
			const title = block(" Title ");
			Object.assign(title.style, { position: "absolute", top: 0, left: 2, userSelect: "none" });
			const hint = block(" esc ");
			Object.assign(hint.style, { position: "absolute", bottom: 0, right: 2, userSelect: "none" });
			const frame = box({}, box({ borderStyle: "rounded" }, block("one"), block("two")), title, hint);
			assert.deepStrictEqual(await screen.show(frame, block("after")), [
				"╭─ Title ──────────╮",
				"│one               │",
				"│two               │",
				"╰──────────── esc ─╯",
				"after",
			]);
			await screen.input(press([1, 1]), drag([19, 3]));
			assert.deepStrictEqual(screen.highlighted(), ["", "one", "two", "", ""]);
			await screen.input(release([19, 3]));
			assert.strictEqual(await screen.copy(), "one\ntwo");
		} finally {
			screen.stop();
		}
	});

	it("keeps the marker of a list item whose first block holds another list", async () => {
		const screen = new Screen(40, 4);
		try {
			const markdown = new Markdown(
				["9. > - quoted one", "   > - quoted two", "10. next"].join("\n"),
				0,
				0,
				defaultMarkdownTheme,
			);
			assert.deepStrictEqual(await screen.show(markdown[DOM_ELEMENT]()), [
				"9. │ - quoted one",
				"   │ - quoted two",
				"10. next",
				"",
			]);
			assert.strictEqual(await screen.select([0, 0], [39, 2]), "9. - quoted one\n- quoted two\n10. next");
			assert.strictEqual(await screen.select([0, 0], [39, 1]), "- quoted one\n- quoted two");
		} finally {
			screen.stop();
		}
	});

	it("copies a code block without its fences or the margin of its lines, keeping its own indentation", async () => {
		const screen = new Screen(40, 8);
		try {
			const code = codeBlock("ts", ["export function add(a: number, b: number): number {", "  return a + b;", "}"]);
			assert.deepStrictEqual(await screen.show(assistantMessage(code)), [
				"",
				" ● ```ts",
				"     export function add(a: number, b:",
				"   number): number {",
				"       return a + b;",
				"     }",
				"   ```",
				"",
			]);

			assert.strictEqual(
				await screen.select([5, 1], [5, 6]),
				"export function add(a: number, b: number): number {\n  return a + b;\n}",
			);
			assert.deepStrictEqual(screen.highlighted().slice(1, 7), [
				"",
				"export function add(a: number, b:",
				"number): number {",
				"  return a + b;",
				"}",
				"",
			]);
		} finally {
			screen.stop();
		}
	});

	it("copies a table with tabs between cells and line breaks between rows, across a cell that wraps", async () => {
		const screen = new Screen(40, 10);
		try {
			const rows = [
				["版本", "核心交付内容"],
				["1.0", "基础 Component 与跨平台终端适配"],
				["2.0", "插件 Sidebar 布局"],
			];
			assert.deepStrictEqual((await screen.show(assistantMessage(table([8, 20], rows, [1, 2, 1])))).slice(1, 9), [
				" ● ┌──────────┬──────────────────────┐",
				"   │ 版本     │ 核心交付内容         │",
				"   ├──────────┼──────────────────────┤",
				"   │ 1.0      │ 基础 Component 与跨  │",
				"   │          │ 平台终端适配         │",
				"   ├──────────┼──────────────────────┤",
				"   │ 2.0      │ 插件 Sidebar 布局    │",
				"   └──────────┴──────────────────────┘",
			]);

			assert.strictEqual(
				await screen.select([3, 1], [38, 8]),
				"版本\t核心交付内容\n1.0\t基础 Component 与跨平台终端适配\n2.0\t插件 Sidebar 布局",
			);
			assert.deepStrictEqual(screen.highlighted().slice(1, 9), [
				"",
				"版本核心交付内容",
				"",
				"1.0基础 Component 与跨",
				"平台终端适配",
				"",
				"2.0插件 Sidebar 布局",
				"",
			]);
		} finally {
			screen.stop();
		}
	});

	it("adds no tab before a child of a row whose text starts with a space", async () => {
		const screen = new Screen(20, 2);
		try {
			await screen.show(box({ flexDirection: "row" }, block("Title"), block("  just now"), block("On")));
			assert.strictEqual(await screen.select([0, 0], [19, 0]), "Title  just now\tOn");
		} finally {
			screen.stop();
		}
	});

	it("adds no tab after a child of a row whose text ends in a space, also where the next one wrapped", async () => {
		const screen = new Screen(20, 4);
		try {
			const row = box({ flexDirection: "row", flexWrap: "wrap" }, block("Low  "), block("Medium  "), block("High  "), block("Max"), block("On"));
			assert.deepStrictEqual((await screen.show(row)).slice(0, 2), ["Low  Medium  High", "MaxOn"]);
			assert.strictEqual(await screen.select([0, 0], [19, 1]), "Low  Medium  High  Max\tOn");
		} finally {
			screen.stop();
		}
	});

	it("copies an empty table cell as an empty column, at the start, middle or end of its row", async () => {
		const screen = new Screen(40, 10);
		try {
			const rows = [
				["Name", "Note", "Value"],
				["foo", "", "42"],
				["", "bar", ""],
				["baz", "qux", "7"],
			];
			assert.deepStrictEqual((await screen.show(table([4, 4, 5], rows, [1, 1, 1, 1]))).slice(0, 9), [
				"┌──────┬──────┬───────┐",
				"│ Name │ Note │ Value │",
				"├──────┼──────┼───────┤",
				"│ foo  │      │ 42    │",
				"├──────┼──────┼───────┤",
				"│      │ bar  │       │",
				"├──────┼──────┼───────┤",
				"│ baz  │ qux  │ 7     │",
				"└──────┴──────┴───────┘",
			]);

			assert.strictEqual(
				await screen.select([0, 1], [39, 7]),
				"Name\tNote\tValue\nfoo\t\t42\n\tbar\t\nbaz\tqux\t7",
			);
			assert.strictEqual(await screen.select([2, 3], [39, 5]), "foo\t\t42\n\tbar");
		} finally {
			screen.stop();
		}
	});

	it("copies cells that start or end with a space, or follow one that does, as columns of their own", async () => {
		const screen = new Screen(40, 12);
		try {
			const rows = [
				["pad", " foo", "ok"],
				["trail", "bar ", "ok"],
				["last", "", "z "],
				["", "bar", "7"],
			];
			await screen.show(table([5, 4, 2], rows, [1, 1, 1, 1]));
			assert.strictEqual(await screen.select([0, 1], [39, 7]), "pad\t foo\tok\ntrail\tbar \tok\nlast\t\tz \n\tbar\t7");
		} finally {
			screen.stop();
		}
	});

	it("adds a tab after a space between children of a row with a gap or an empty child between them", async () => {
		const screen = new Screen(20, 3);
		try {
			await screen.show(
				box(
					{},
					box({ flexDirection: "row", columnGap: 1 }, block("a "), block("b")),
					box({ flexDirection: "row" }, block("a "), block(""), block("b")),
				),
			);
			assert.strictEqual(await screen.select([0, 0], [39, 1]), "a \tb\na \t\tb");
		} finally {
			screen.stop();
		}
	});

	it("copies a quote, a legacy component and a paragraph, with blank lines between them", async () => {
		const screen = new Screen(40, 10);
		try {
			const content = [
				quote(block("这是一段跨行折开的引用结论，左侧竖线不会进入剪贴板。")),
				spacer(),
				legacy(MERMAID),
				spacer(),
				block("流程图下方的总结说明。"),
			];
			assert.deepStrictEqual((await screen.show(assistantMessage(...content))).slice(1, 9), [
				" ● │ 这是一段跨行折开的引用结论，左侧竖",
				"   │ 线不会进入剪贴板。",
				"",
				`   ${MERMAID[0]}`,
				`   ${MERMAID[1]}`,
				`   ${MERMAID[2]}`,
				"",
				"   流程图下方的总结说明。",
			]);

			assert.strictEqual(
				await screen.select([5, 1], [39, 8]),
				`这是一段跨行折开的引用结论，左侧竖线不会进入剪贴板。\n\n${MERMAID.join("\n")}\n\n流程图下方的总结说明。`,
			);
			assert.deepStrictEqual(screen.highlighted().slice(1, 9), [
				"这是一段跨行折开的引用结论，左侧竖",
				"线不会进入剪贴板。",
				"",
				...MERMAID,
				"",
				"流程图下方的总结说明。",
			]);
		} finally {
			screen.stop();
		}
	});

	it("selects from the nearest text when the pointer is on a marker, a margin, a border or a blank row", async () => {
		const screen = new Screen(40, 12);
		try {
			const code = codeBlock("", ["first();", "second();"]);
			await screen.show(
				userMessage("short question"),
				assistantMessage(block("one answer"), spacer(), code, spacer(), table([3, 3], [["a", "b"]], [1])),
			);
			assert.deepStrictEqual(screen.tui.screen(), [
				" ❯ short question",
				"",
				" ● one answer",
				"",
				"   ```",
				"     first();",
				"     second();",
				"   ```",
				"",
				"   ┌─────┬─────┐",
				"   │ a   │ b   │",
				"   └─────┴─────┘",
			]);
			const matrix: [string, Cell, Cell, string][] = [
				["from the gutter to past the end of a line", [0, 0], [30, 0], "short question"],
				["from a message marker", [1, 2], [8, 2], "one an"],
				["from past the end of a line, backwards", [30, 2], [7, 2], "answer"],
				["from a blank row between messages", [10, 1], [8, 2], "one an"],
				["to a blank row, which ends where the next text starts", [3, 2], [20, 3], "one answer"],
				["from a fence", [3, 4], [11, 6], "first();\nsecond("],
				["from the margin of a code line", [3, 6], [13, 6], "second();"],
				["to a fence below the code", [5, 5], [10, 7], "first();\nsecond();"],
				["from a border between two cells", [9, 10], [11, 10], "b"],
				["from the row past the last text", [20, 11], [9, 10], "b"],
			];
			for (const [name, from, to, expected] of matrix) {
				assert.strictEqual(await screen.select(from, to), expected, name);
			}
		} finally {
			screen.stop();
		}
	});

	it("copies the same text when dragging backwards", async () => {
		const screen = new Screen(40, 8);
		try {
			await screen.show(userMessage("first message here"), assistantMessage(block("second message there")));
			const forwards = await screen.select([9, 0], [8, 2]);
			assert.strictEqual(forwards, "message here\n\nsecond");
			assert.strictEqual(await screen.select([8, 2], [9, 0]), forwards);
			assert.deepStrictEqual(screen.highlighted().slice(0, 3), ["message here", "", "second"]);
		} finally {
			screen.stop();
		}
	});

	it("keeps a selection on its text while the view scrolls, text streams in, content above changes and the width changes", async () => {
		const screen = new Screen(40, 6);
		try {
			const paragraphs = Array.from({ length: 12 }, (_, index) => block(`paragraph ${index} alpha beta gamma`));
			const collapsible = box({}, block("details that collapse"));
			const streamed = block("streaming");
			await screen.show(collapsible, ...paragraphs, streamed);
			screen.tui.host.scrollBy(-100);
			await screen.tui.draw();
			assert.deepStrictEqual(screen.tui.screen().slice(0, 4), [
				"details that collapse",
				"paragraph 0 alpha beta gamma",
				"paragraph 1 alpha beta gamma",
				"paragraph 2 alpha beta gamma",
			]);
			const expected = "beta gamma\nparagraph 1 alpha beta gamma\nparagraph 2 alpha";
			assert.strictEqual(await screen.select([18, 1], [16, 3]), expected);

			await screen.input(wheel("down", [5, 2]));
			assert.strictEqual(screen.tui.host.viewportTop, 1);
			assert.deepStrictEqual(screen.highlighted().slice(0, 3), ["beta gamma", "paragraph 1 alpha beta gamma", "paragraph 2 alpha"]);
			assert.strictEqual(await screen.copy(), expected);

			streamed.append(" more text\nand a new line");
			paragraphs[11]!.append(" grows");
			await screen.tui.draw();
			assert.strictEqual(await screen.copy(), expected);

			collapsible.hidden = true;
			await screen.tui.draw();
			assert.strictEqual(await screen.copy(), expected);
			assert.deepStrictEqual(screen.highlighted().slice(0, 2), ["paragraph 1 alpha beta gamma", "paragraph 2 alpha"]);
			collapsible.hidden = false;
			screen.root.insertBefore(block("a new first row"), collapsible);
			await screen.tui.draw();
			assert.strictEqual(await screen.copy(), expected);

			await screen.tui.resize(14, 6);
			await screen.tui.draw();
			assert.strictEqual(await screen.copy(), expected);
		} finally {
			screen.stop();
		}
	});

	it("scrolls and extends a selection held past the edge of its scroll view", async () => {
		const screen = new Screen(20, 4);
		try {
			await screen.show(...Array.from({ length: 12 }, (_, index) => block(`line ${index + 1}`)));
			assert.strictEqual(screen.tui.host.viewportTop, 0);
			await screen.input(press([0, 1]), drag([0, 3]));
			for (let frame = 0; frame < 50 && screen.tui.host.viewportTop < 3; frame++) await screen.tui.flush();
			const top = screen.tui.host.viewportTop;
			assert.ok(top >= 3, `expected the view to scroll down, it is at ${top}`);
			await screen.input(release([0, 3]));
			const lines = Array.from({ length: top + 2 }, (_, index) => `line ${index + 2}`);
			assert.strictEqual(screen.copied.at(-1), [...lines, "l"].join("\n"));
		} finally {
			screen.stop();
		}
	});

	it("keeps a drag's selection in a list, a table or a quote while more of it streams in", async () => {
		const cases = [
			["Intro.\n\n- first item\n- second item", "\n- [ ] third item", "second", "Intro.\n\n- first item\n- second"],
			["Intro.\n\n| a | b |\n|---|---|\n| one | two |", "\n| a wider cell | four |", "one", "Intro.\n\na\tb\none"],
			["Intro.\n\n> first line\n> second line", "\n> third line", "second", "Intro.\n\nfirst line\nsecond"],
		] as const;
		for (const [text, more, word, copied] of cases) {
			const screen = new Screen(40, 12);
			try {
				const markdown = new Markdown(text, 0, 0, defaultMarkdownTheme);
				const lines = await screen.show(markdown[DOM_ELEMENT]());
				const row = lines.findIndex((line) => line.includes(word));
				const end: Cell = [visibleWidth(lines[row]!.slice(0, lines[row]!.indexOf(word))) + word.length - 1, row];
				await screen.input(press([0, 0]), drag(end));
				const highlighted = screen.highlighted();
				for (let length = 1; length <= more.length; length++) {
					markdown.setText(text + more.slice(0, length));
					markdown[DOM_ELEMENT]();
					await screen.tui.draw();
					assert.deepStrictEqual(screen.highlighted(), highlighted, `after ${JSON.stringify(more.slice(0, length))}`);
				}
				await screen.input(release(end));
				assert.strictEqual(screen.copied.at(-1), copied);
			} finally {
				screen.stop();
			}
		}
	});

	it("keeps a word selected in a list that becomes loose, or in a table that a block after it ends, as more streams in", async () => {
		const cases = [
			["- first item\n- second item\n- third item", "\n\n- fourth item", "third"],
			["| a | b |\n|---|---|\n| one | two |", "\n```js\nconst x = 1;\n```", "one"],
			["| a | b |\n|---|---|\n| one | two |", "\n---\n\nTail.", "one"],
		] as const;
		for (const [text, more, word] of cases) {
			const screen = new Screen(40, 12);
			try {
				const markdown = new Markdown(text, 0, 0, defaultMarkdownTheme);
				const lines = await screen.show(markdown[DOM_ELEMENT]());
				const row = lines.findIndex((line) => line.includes(word));
				const start = visibleWidth(lines[row]!.slice(0, lines[row]!.indexOf(word)));
				assert.strictEqual(await screen.select([start, row], [start + word.length - 1, row]), word);
				for (let length = 1; length <= more.length; length++) {
					markdown.setText(text + more.slice(0, length));
					markdown[DOM_ELEMENT]();
					await screen.tui.draw();
					const highlighted = screen.highlighted().filter((line) => line !== "");
					assert.deepStrictEqual(highlighted, [word], `after ${JSON.stringify(more.slice(0, length))}`);
				}
				assert.strictEqual(await screen.copy(), word);
			} finally {
				screen.stop();
			}
		}
	});

	it("copies a list item that becomes a task while it streams in with its checkbox", async () => {
		const screen = new Screen(40, 6);
		try {
			const text = "Intro.\n\n- first item\n- [ ] task item";
			const markdown = new Markdown("Intro.\n\n- first item\n-", 0, 0, defaultMarkdownTheme);
			await screen.show(markdown[DOM_ELEMENT]());
			for (let length = "Intro.\n\n- first item\n-".length + 1; length <= text.length; length++) {
				markdown.setText(text.slice(0, length));
				markdown[DOM_ELEMENT]();
				await screen.tui.draw();
			}
			assert.strictEqual(await screen.select([0, 0], [39, 3]), "Intro.\n\n- first item\n- [ ] task item");
		} finally {
			screen.stop();
		}
	});

	it("keeps a selection in a Markdown document when its theme changes", async () => {
		const screen = new Screen(40, 8);
		try {
			const markdown = new Markdown("A paragraph of text.\n\n```js\nconst x = 1;\n```", 0, 0, defaultMarkdownTheme);
			const lines = await screen.show(markdown[DOM_ELEMENT]());
			const code = lines.findIndex((line) => line.includes("const x"));
			const copied = await screen.select([2, 0], [lines[code]!.indexOf("x"), code]);
			assert.strictEqual(copied, "paragraph of text.\n\nconst x");
			const highlighted = screen.highlighted();
			const one = lines[code]!.indexOf("1");
			const unstyled = screen.tui.cell(one, code);
			markdown.setTheme({
				...defaultMarkdownTheme,
				highlightCode: (source) => source.split("\n").map((line) => `\x1b[31m${line}\x1b[39m`),
			});
			markdown[DOM_ELEMENT]();
			await screen.tui.draw();
			assert.notDeepStrictEqual(screen.tui.cell(one, code), unstyled);
			assert.deepStrictEqual(screen.highlighted(), highlighted);
			assert.strictEqual(await screen.copy(), "paragraph of text.\n\nconst x");
		} finally {
			screen.stop();
		}
	});

	it("moves the end of the selection to where the text it ends in was, once that text leaves the document", async () => {
		const screen = new Screen(40, 6);
		try {
			const removed = block("second paragraph");
			await screen.show(block("first paragraph"), removed, block("third paragraph"));
			assert.strictEqual(await screen.select([6, 0], [6, 1]), "paragraph\nsecond ");
			removed.remove();
			await screen.tui.draw();
			assert.deepStrictEqual(screen.highlighted(), ["paragraph", "", "", "", "", ""]);
			assert.strictEqual(await screen.copy(), "paragraph");
		} finally {
			screen.stop();
		}
	});

	it("copies what is left of a selection once the code that removes the row it ends in awaits, before the next frame", async () => {
		const screen = new Screen(40, 7);
		try {
			const { steps } = await showProgress(screen);
			assert.strictEqual(
				await screen.select([11, 1], [10, 4]),
				"worktree demo\nChecked repo\nCreated worktree\nCopying",
			);
			steps[2]!.remove();
			await Promise.resolve();
			assert.strictEqual(await screen.copy(), "worktree demo\nChecked repo\nCreated worktree");
			await screen.tui.draw();
			assert.deepStrictEqual(screen.highlighted().slice(1, 5), [
				"worktree demo",
				"Checked repo",
				"Created worktree",
				"",
			]);
		} finally {
			screen.stop();
		}
	});

	it("keeps a selection whose end row changes its style or appends text, and collapses replaced text or removed rows synchronously", async () => {
		const screen = new Screen(40, 7);
		try {
			const { list, steps, copying } = await showProgress(screen);
			assert.strictEqual(
				await screen.select([11, 1], [10, 4]),
				"worktree demo\nChecked repo\nCreated worktree\nCopying",
			);
			const highlighted = screen.highlighted();
			steps[2]!.style.paddingLeft = 4;
			copying.style.bold = true;
			assert.strictEqual((await screen.tui.draw())[4], "    ⠋ Copying files");
			assert.deepStrictEqual(screen.highlighted(), highlighted);

			copying.append("...");
			assert.strictEqual(await screen.copy(), "worktree demo\nChecked repo\nCreated worktree\nCopying");

			copying.replaceChildren("Copied 3 files");
			assert.strictEqual(await screen.copy(), "worktree demo\nChecked repo\nCreated worktree");
			await screen.tui.draw();
			assert.deepStrictEqual(screen.highlighted().slice(1, 5), [
				"worktree demo",
				"Checked repo",
				"Created worktree",
				"",
			]);

			assert.strictEqual(
				await screen.select([11, 1], [12, 4]),
				"worktree demo\nChecked repo\nCreated worktree\nCopied ",
			);
			steps[2]!.remove();
			list.append(step("✓", block("Copied 3 files")));
			assert.strictEqual(await screen.copy(), "worktree demo\nChecked repo\nCreated worktree");
			await screen.tui.draw();
			assert.deepStrictEqual(screen.highlighted().slice(1, 5), [
				"worktree demo",
				"Checked repo",
				"Created worktree",
				"",
			]);
		} finally {
			screen.stop();
		}
	});

	it("shrinks a selection to what is before the rows that leave the document", async () => {
		const screen = new Screen(40, 7);
		try {
			const { list } = await showProgress(screen);
			assert.strictEqual(
				await screen.select([11, 1], [10, 4]),
				"worktree demo\nChecked repo\nCreated worktree\nCopying",
			);
			list.replaceChildren();
			assert.deepStrictEqual((await screen.tui.draw()).slice(0, 3), [
				"first message",
				"● Creating worktree demo",
				"next message",
			]);
			assert.deepStrictEqual(screen.highlighted(), ["", "worktree demo", "", "", "", "", ""]);
			assert.strictEqual(await screen.copy(), "worktree demo");
		} finally {
			screen.stop();
		}
	});

	it("ends a selection whose two ends leave the document synchronously, and goes on from where they were while the button is held", async () => {
		const screen = new Screen(40, 7);
		try {
			const { list, steps } = await showProgress(screen);
			assert.strictEqual(await screen.select([4, 4], [10, 4]), "Copying");
			const replacement1 = step("✓", block("Copied 3 files"));
			steps[2]!.remove();
			assert.strictEqual(screen.tui.host.hasActiveSelection(), false);
			list.append(replacement1);
			await screen.tui.draw();
			assert.deepStrictEqual(screen.highlighted(), Array(7).fill(""));
			assert.strictEqual(await screen.copy(), undefined);

			await screen.input(press([4, 4]), drag([10, 4]));
			replacement1.remove();
			list.append(step("✓", block("Copied all files")));
			await screen.tui.draw();
			assert.deepStrictEqual(screen.highlighted(), Array(7).fill(""));
			await screen.input(drag([3, 5]), release([3, 5]));
			assert.strictEqual(screen.copied.at(-1), "Copied all files\nnext");
		} finally {
			screen.stop();
		}
	});

	it("moves the anchor of a drag to where its row was once the row leaves the document, and the drag goes on from there", async () => {
		const screen = new Screen(40, 7);
		try {
			const { steps } = await showProgress(screen);
			await screen.input(press([6, 3]), drag([8, 4]));
			assert.deepStrictEqual(screen.highlighted().slice(3, 5), ["eated worktree", "Copyi"]);
			steps[1]!.remove();
			assert.deepStrictEqual((await screen.tui.draw()).slice(2, 5), [
				"  ✓ Checked repo",
				"  ⠋ Copying files",
				"next message",
			]);
			assert.deepStrictEqual(screen.highlighted().slice(2, 5), ["", "Copyi", ""]);
			await screen.input(drag([3, 4]), release([3, 4]));
			assert.strictEqual(screen.copied.at(-1), "Copying files\nnext");
		} finally {
			screen.stop();
		}
	});

	it("copies what is left of a drag on release, after the row the drag started in was replaced", async () => {
		const screen = new Screen(40, 7);
		try {
			const { list, steps } = await showProgress(screen);
			await screen.input(press([10, 4]), drag([11, 1]));
			assert.deepStrictEqual(screen.highlighted().slice(1, 5), [
				"worktree demo",
				"Checked repo",
				"Created worktree",
				"Copying",
			]);
			steps[2]!.remove();
			list.append(step("✓", block("Copied 3 files")));
			await screen.tui.draw();
			assert.deepStrictEqual(screen.highlighted().slice(1, 5), [
				"worktree demo",
				"Checked repo",
				"Created worktree",
				"",
			]);
			await screen.input(release([11, 1]));
			assert.strictEqual(screen.copied.at(-1), "worktree demo\nChecked repo\nCreated worktree");
		} finally {
			screen.stop();
		}
	});

	it("copies what is left of a drag on a release that comes before the next frame, after the row the drag ends in leaves the document", async () => {
		const screen = new Screen(40, 7);
		try {
			const { steps } = await showProgress(screen);
			await screen.input(press([11, 1]), drag([10, 4]));
			assert.deepStrictEqual(screen.highlighted().slice(1, 5), [
				"worktree demo",
				"Checked repo",
				"Created worktree",
				"Copying",
			]);
			steps[2]!.remove();
			await screen.input(release([10, 4]));
			assert.deepStrictEqual(screen.highlighted().slice(1, 5), [
				"worktree demo",
				"Checked repo",
				"Created worktree",
				"",
			]);
			assert.deepStrictEqual(screen.copied, ["worktree demo\nChecked repo\nCreated worktree"]);
		} finally {
			screen.stop();
		}
	});

	it("moves the end of a selection to where a legacy component was once it leaves the layout", async () => {
		const screen = new Screen(30, 4);
		try {
			const rows: Component = { render: () => ["legacy row"], invalidate: () => {} };
			const stack = new VStack([
				{ component: mounted(box({}, block("first line"))), shrink: 0 },
				{ component: rows, shrink: 0 },
			]);
			screen.tui.host.setLayoutRoot(stack);
			await screen.tui.start();
			assert.deepStrictEqual(await screen.tui.draw(), ["first line", "legacy row", "", ""]);
			assert.strictEqual(await screen.select([6, 0], [5, 1]), "line\nlegacy");
			stack.removeChild(rows);
			await screen.tui.draw();
			assert.deepStrictEqual(screen.highlighted(), ["line", "", "", ""]);
			assert.strictEqual(await screen.copy(), "line");
		} finally {
			screen.stop();
		}
	});

	it("moves an end to the last or the first row of a legacy component that has text, past its blank rows", async () => {
		const screen = new Screen(30, 7);
		try {
			const [first, middle] = [block("first"), block("middle")];
			assert.deepStrictEqual(await screen.show(first, legacy(["", "ready", ""]), middle, block("last")), [
				"first",
				"",
				"ready",
				"",
				"middle",
				"last",
				"",
			]);
			assert.strictEqual(await screen.select([2, 0], [2, 4]), "rst\n\nready\n\nmid");
			middle.remove();
			await screen.tui.draw();
			assert.deepStrictEqual(screen.highlighted().slice(0, 5), ["rst", "", "ready", "", ""]);
			assert.strictEqual(await screen.copy(), "rst\n\nready");

			assert.strictEqual(await screen.select([2, 0], [1, 4]), "rst\n\nready\n\nla");
			first.remove();
			await screen.tui.draw();
			assert.deepStrictEqual(screen.highlighted().slice(0, 4), ["", "ready", "", "la"]);
			assert.strictEqual(await screen.copy(), "ready\n\nla");
		} finally {
			screen.stop();
		}
	});

	it("synchronously clears a selection when its nodes are removed and re-inserted, and keeps it when only unkept rows are removed", async () => {
		const screen = new Screen(40, 5);
		try {
			const [first, middle, latest, newest] = [block("first entry"), block("middle entry"), block("latest"), block("newest")];
			const transcript = box({}, first, middle, latest);
			await screen.show(transcript);

			assert.strictEqual(await screen.select([0, 1], [5, 2]), "middle entry\nlatest");
			for (const row of [...transcript.children]) row.remove();
			for (const row of [middle, latest, newest]) transcript.insertBefore(row, null);
			assert.strictEqual(screen.tui.host.hasActiveSelection(), false);
			assert.strictEqual(await screen.copy(), undefined);
			assert.deepStrictEqual((await screen.tui.draw()).slice(0, 3), ["middle entry", "latest", "newest"]);
			assert.deepStrictEqual(screen.highlighted().slice(0, 3), ["", "", ""]);

			assert.strictEqual(await screen.select([7, 0], [2, 1]), "entry\nlat");
			middle.remove();
			assert.strictEqual(await screen.copy(), "lat");
			assert.deepStrictEqual((await screen.tui.draw()).slice(0, 2), ["latest", "newest"]);
			assert.deepStrictEqual(screen.highlighted().slice(0, 2), ["lat", ""]);
		} finally {
			screen.stop();
		}
	});

	it("synchronously collapses a selection when its node is moved via append, insertBefore, or replaceChildren", async () => {
		const screen = new Screen(40, 4);
		try {
			const [first, second, third] = [block("first"), block("second"), block("third")];
			const list = box({}, first, second, third);
			await screen.show(list);

			assert.strictEqual(await screen.select([0, 0], [4, 0]), "first");
			list.append(first);
			assert.strictEqual(screen.tui.host.hasActiveSelection(), false);
			assert.strictEqual(await screen.copy(), undefined);
			await screen.tui.draw();
			assert.deepStrictEqual(screen.highlighted().slice(0, 3), ["", "", ""]);

			assert.strictEqual(await screen.select([0, 2], [4, 2]), "first");
			list.insertBefore(first, second);
			assert.strictEqual(screen.tui.host.hasActiveSelection(), false);
			assert.strictEqual(await screen.copy(), undefined);
			await screen.tui.draw();

			assert.strictEqual(await screen.select([0, 0], [4, 0]), "first");
			list.replaceChildren(third, second, first);
			assert.strictEqual(screen.tui.host.hasActiveSelection(), false);
			assert.strictEqual(await screen.copy(), undefined);
			await screen.tui.draw();
		} finally {
			screen.stop();
		}
	});

	it("opens the link a press is on when its row is rebuilt before the release, and selects and copies nothing", async () => {
		const screen = new Screen(40, 4);
		try {
			const progress = (...more: string[]) => block("Fetching ", link("the docs", "https://example.com/docs"), ...more);
			const body = box({}, progress());
			await screen.show(block("Fetch"), body);
			await screen.input(press([10, 1]));
			body.replaceChildren(progress(" (1 KB)"));
			assert.strictEqual((await screen.tui.draw())[1], "Fetching the docs (1 KB)");
			await screen.input(release([10, 1]));
			assert.deepStrictEqual(screen.opened, ["https://example.com/docs"]);
			assert.deepStrictEqual(screen.highlighted(), ["", "", "", ""]);
			assert.strictEqual(screen.tui.host.hasActiveSelection(), false);
			assert.strictEqual(await screen.copy(), undefined);
			assert.deepStrictEqual(screen.copied, []);
		} finally {
			screen.stop();
		}
	});

	it("copies what a drag highlights on a release where the pointer stayed, after rows under the pointer leave a view kept at its end", async () => {
		const drop = async (to: Cell) => {
			const screen = new Screen(40, 5);
			try {
				const title = block("Creating worktree demo");
				const steps = box({}, step("✓", block("Checked repo")), step("⠋", block("Copying files")));
				const progress = box({ paddingTop: 1 }, box({ flexDirection: "row" }, decoration("● "), grow(title)), steps);
				screen.root.append(...[1, 2, 3, 4].map((turn) => block(`message ${turn}`)), progress);
				screen.tui.host.setLayoutRoot(
					new LegacyScrollView(mounted(screen.root), { primary: true, scrollbar: "hidden", follow: "end" }),
				);
				await screen.tui.start();
				assert.deepStrictEqual(await screen.tui.draw(), [
					"message 4",
					"",
					"● Creating worktree demo",
					"  ✓ Checked repo",
					"  ⠋ Copying files",
				]);
				await screen.input(press([0, 2]), drag(to));
				assert.deepStrictEqual(screen.highlighted(), ["", "", "Creating worktree demo", "Checked repo", ""]);
				title.replaceChildren("Entered worktree demo");
				steps.remove();
				assert.deepStrictEqual(await screen.tui.draw(), ["message 2", "message 3", "message 4", "", "● Entered worktree demo"]);
				const held = screen.highlighted();
				await screen.input(release(to));
				return { held, released: screen.highlighted(), copied: screen.copied };
			} finally {
				screen.stop();
			}
		};
		const entered = ["", "", "", "", "Entered worktree demo"];
		const kept = { held: entered, released: entered, copied: ["Entered worktree demo"] };
		const runningSpinner: Cell = [2, 4];
		const checkedEnd: Cell = [15, 3];
		assert.deepStrictEqual([await drop(runningSpinner), await drop(checkedEnd)], [kept, kept]);
	});

	it("copies what a drag highlights on a release where the pointer stayed, after rows above it leave the document", async () => {
		const screen = new Screen(40, 7);
		try {
			const rows = [1, 2, 3].flatMap((turn) => [block(`question ${turn}`), block(`answer ${turn}`)]);
			await screen.show(...rows);
			await screen.input(press([0, 2]), drag([5, 3]));
			assert.deepStrictEqual(screen.highlighted().slice(0, 4), ["", "", "question 2", "answer"]);
			rows[0]!.remove();
			rows[1]!.remove();
			assert.deepStrictEqual((await screen.tui.draw()).slice(0, 4), ["question 2", "answer 2", "question 3", "answer 3"]);
			assert.deepStrictEqual(screen.highlighted().slice(0, 4), ["question 2", "answer", "", ""]);
			await screen.input(release([5, 3]));
			assert.deepStrictEqual(screen.highlighted().slice(0, 4), ["question 2", "answer", "", ""]);
			assert.deepStrictEqual(screen.copied, ["question 2\nanswer"]);
		} finally {
			screen.stop();
		}
	});

	it("extends a drag to where the button is released when that is not where the pointer last was", async () => {
		const screen = new Screen(40, 7);
		try {
			const rows = [1, 2, 3].flatMap((turn) => [block(`question ${turn}`), block(`answer ${turn}`)]);
			await screen.show(...rows);
			await screen.input(press([0, 2]), drag([5, 3]));
			rows[0]!.remove();
			rows[1]!.remove();
			await screen.tui.draw();
			await screen.input(release([5, 2]));
			assert.deepStrictEqual(screen.highlighted().slice(0, 4), ["question 2", "answer 2", "questi", ""]);
			assert.deepStrictEqual(screen.copied, ["question 2\nanswer 2\nquesti"]);
		} finally {
			screen.stop();
		}
	});

	it("extends a held drag to the text the wheel scrolls under the pointer, which a release where the pointer stayed copies", async () => {
		const scrollThenRelease = async (to: Cell) => {
			const screen = new Screen(20, 6);
			try {
				await screen.show(...lineTexts(1, 12).map((text) => block(text)));
				await screen.input(press([0, 3]), drag([3, 4]));
				assert.deepStrictEqual(screen.highlighted(), ["", "", "", "line 4", "line", ""]);
				await screen.input(wheel("down", [3, 4]), wheel("down", [3, 4]));
				assert.deepStrictEqual(screen.tui.screen(), lineTexts(3, 8));
				const held = screen.highlighted();
				await screen.input(release(to));
				return { held, released: screen.highlighted(), copied: screen.copied };
			} finally {
				screen.stop();
			}
		};
		const held = ["", "line 4", "line 5", "line 6", "line", ""];
		assert.deepStrictEqual(await scrollThenRelease([3, 4]), {
			held,
			released: held,
			copied: ["line 4\nline 5\nline 6\nline"],
		});
		assert.deepStrictEqual(await scrollThenRelease([5, 5]), {
			held,
			released: ["", "line 4", "line 5", "line 6", "line 7", "line 8"],
			copied: ["line 4\nline 5\nline 6\nline 7\nline 8"],
		});
	});

	it("leaves a held drag as it is on a turn of the wheel that scrolls nothing, after text streamed in under the pointer", async () => {
		const screen = new Screen(20, 4);
		try {
			screen.root.append(...lineTexts(1, 6).map((text) => block(text)));
			screen.tui.host.setLayoutRoot(
				new LegacyScrollView(mounted(screen.root), { primary: true, scrollbar: "hidden", follow: "end" }),
			);
			await screen.tui.start();
			assert.deepStrictEqual(await screen.tui.draw(), lineTexts(3, 6));
			await screen.input(press([0, 1]), drag([3, 2]));
			screen.root.append(block("line 7"));
			assert.deepStrictEqual(await screen.tui.draw(), lineTexts(4, 7));
			const held = ["line 4", "line", "", ""];
			assert.deepStrictEqual(screen.highlighted(), held);
			await screen.input(wheel("down", [3, 2]));
			assert.deepStrictEqual(screen.highlighted(), held);
			await screen.input(release([3, 2]));
			assert.deepStrictEqual(screen.highlighted(), held);
			assert.deepStrictEqual(screen.copied, ["line 4\nline"]);
		} finally {
			screen.stop();
		}
	});

	it("extends a held drag to the text a turn of the wheel scrolls under the pointer after a view with no selectable text", async () => {
		const screen = new Screen(20, 4);
		try {
			const folded = [1, 2, 3, 4, 5, 6].map((count) => {
				const row = block(`· Read ${count} files`);
				row.style.userSelect = "none";
				return row;
			});
			await screen.show(
				...lineTexts(1, 4).map((text) => block(text)),
				...folded,
				...lineTexts(5, 8).map((text) => block(text)),
			);
			await screen.input(press([0, 0]), drag([3, 3]));
			assert.deepStrictEqual(screen.highlighted(), ["line 1", "line 2", "line 3", "line"]);
			await screen.input(...Array.from({ length: 6 }, () => wheel("down", [3, 3])));
			assert.deepStrictEqual(screen.tui.screen(), [
				"· Read 3 files",
				"· Read 4 files",
				"· Read 5 files",
				"· Read 6 files",
			]);
			await screen.input(wheel("down", [3, 3]));
			assert.deepStrictEqual(screen.tui.screen(), ["· Read 4 files", "· Read 5 files", "· Read 6 files", "line 5"]);
			assert.deepStrictEqual(screen.highlighted(), ["", "", "", "line"]);
			await screen.input(release([3, 3]));
			assert.deepStrictEqual(screen.highlighted(), ["", "", "", "line"]);
			assert.deepStrictEqual(screen.copied, ["line 1\nline 2\nline 3\nline 4\nline"]);
		} finally {
			screen.stop();
		}
	});

	it("ends a drag whose release was lost at the next move of the pointer, copying what it highlights, after which the wheel leaves the selection as it is", async () => {
		const screen = new Screen(20, 6);
		try {
			await screen.show(...lineTexts(1, 12).map((text) => block(text)));
			await screen.input(press([0, 3]), drag([3, 4]));
			const highlighted = ["", "", "", "line 4", "line", ""];
			assert.deepStrictEqual(screen.highlighted(), highlighted);
			await screen.input(move([5, 5]));
			assert.deepStrictEqual(screen.highlighted(), highlighted);
			assert.deepStrictEqual(screen.copied, ["line 4\nline"]);
			await screen.input(wheel("down", [5, 5]), wheel("down", [5, 5]));
			assert.deepStrictEqual(screen.tui.screen(), lineTexts(3, 8));
			assert.deepStrictEqual(screen.highlighted(), ["", "line 4", "line", "", "", ""]);
			assert.deepStrictEqual(screen.copied, ["line 4\nline"]);
		} finally {
			screen.stop();
		}
	});

	it("stops scrolling a drag held past the edge of its scroll view whose release was lost at the next move of the pointer, keeping and copying what it highlights", async (t) => {
		const screen = new Screen(20, 4);
		try {
			await screen.show(...lineTexts(1, 12).map((text) => block(text)));
			t.mock.timers.enable({ apis: ["setInterval"] });
			await screen.input(press([0, 1]), drag([0, 3]));
			t.mock.timers.tick(100);
			await screen.tui.draw();
			assert.deepStrictEqual(screen.tui.screen(), lineTexts(3, 6));
			const highlighted = ["line 3", "line 4", "line 5", "l"];
			assert.deepStrictEqual(screen.highlighted(), highlighted);
			await screen.input(move([5, 2]));
			assert.deepStrictEqual(screen.copied, ["line 2\nline 3\nline 4\nline 5\nl"]);
			t.mock.timers.tick(200);
			await screen.tui.draw();
			assert.deepStrictEqual(screen.tui.screen(), lineTexts(3, 6));
			assert.deepStrictEqual(screen.highlighted(), highlighted);
			assert.deepStrictEqual(screen.copied, ["line 2\nline 3\nline 4\nline 5\nl"]);
		} finally {
			screen.stop();
		}
	});

	it("ends a press on a link whose release was lost at the next move of the pointer, opening no link and copying nothing", async () => {
		const screen = new Screen(30, 4);
		try {
			await screen.show(
				block("read the ", link("docs", "https://example.com/docs"), " first"),
				...lineTexts(1, 8).map((text) => block(text)),
			);
			await screen.input(press([10, 0]), move([12, 2]));
			assert.deepStrictEqual(screen.highlighted(), ["", "", "", ""]);
			await screen.input(wheel("down", [12, 2]), wheel("down", [12, 2]));
			assert.deepStrictEqual(screen.tui.screen(), lineTexts(2, 5));
			assert.deepStrictEqual(screen.highlighted(), ["", "", "", ""]);
			assert.deepStrictEqual(screen.copied, []);
			assert.deepStrictEqual(screen.opened, []);
		} finally {
			screen.stop();
		}
	});

	it("opens the link under a click, which ends the selection there was and copies nothing", async () => {
		const screen = new Screen(40, 3);
		try {
			await screen.show(block("read the ", link("docs", "https://example.com/docs"), " first"));
			assert.strictEqual(await screen.select([0, 0], [3, 0]), "read");
			assert.strictEqual(await screen.click([10, 0]), undefined);
			assert.deepStrictEqual(screen.opened, ["https://example.com/docs"]);
			assert.deepStrictEqual(screen.highlighted(), ["", "", ""]);
			assert.deepStrictEqual(screen.copied, ["read"]);
		} finally {
			screen.stop();
		}
	});

	it("keeps a double-clicked word when text moves under the pointer before the release", async () => {
		const screen = new Screen(30, 4);
		try {
			const above = box({}, block("question"));
			await screen.show(above, block("alpha beta gamma"));
			await screen.input(press([7, 1]), release([7, 1]), press([7, 1]));
			above.append(block("first second third"));
			assert.deepStrictEqual((await screen.tui.draw()).slice(0, 3), ["question", "first second third", "alpha beta gamma"]);
			await screen.input(release([7, 1]));
			assert.deepStrictEqual(screen.highlighted(), ["", "", "beta", ""]);
			assert.deepStrictEqual(screen.copied, ["beta"]);
		} finally {
			screen.stop();
		}
	});

	it("lets go of the text it was last clicked in once that text leaves the document", async () => {
		setFlagsFromString("--expose-gc");
		const gc = runInNewContext("gc") as (options: { execution: "async" }) => Promise<void>;
		const screen = new Screen(40, 4);
		try {
			const removed = new WeakRef(box({}, block("hello world")));
			await screen.show(removed.deref()!, block("next message"));
			assert.strictEqual(await screen.click([2, 0]), undefined);
			removed.deref()!.remove();
			await screen.tui.draw();
			await gc({ execution: "async" });
			assert.strictEqual(removed.deref(), undefined);
		} finally {
			screen.stop();
		}
	});

	it("lets go of a selected legacy leaf once it leaves the document while a layout effect is registered", async () => {
		setFlagsFromString("--expose-gc");
		const gc = runInNewContext("gc") as (options: { execution: "async" }) => Promise<void>;
		const screen = new Screen(40, 4);
		try {
			screen.tui.host.addLayoutEffect(() => {});
			const removed = new WeakRef(legacy(["legacy row"]));
			await screen.show(removed.deref()!, block("next message"));
			assert.strictEqual(await screen.select([0, 0], [5, 0]), "legacy");
			removed.deref()!.remove();
			await screen.tui.draw();
			await gc({ execution: "async" });
			assert.strictEqual(removed.deref(), undefined);
		} finally {
			screen.stop();
		}
	});

	it("selects whole wide characters and emoji at narrow widths", async () => {
		const screen = new Screen(5, 6);
		try {
			assert.deepStrictEqual(await screen.show(block("中文字符串👨‍👩‍👧‍👦测试")), ["中文", "字符", "串👨‍👩‍👧‍👦", "测试", "", ""]);
			assert.strictEqual(await screen.select([3, 0], [0, 2]), "文字符串");
			assert.deepStrictEqual(screen.highlighted().slice(0, 4), ["文", "字符", "串", ""]);
			assert.strictEqual(await screen.select([3, 2], [4, 2]), "👨‍👩‍👧‍👦");
			assert.strictEqual(await screen.select([2, 2], [0, 3]), "👨‍👩‍👧‍👦测");
			assert.strictEqual(await screen.select([4, 1], [0, 3]), "串👨‍👩‍👧‍👦测");
			assert.strictEqual(await screen.select([4, 0], [1, 1]), "字");
		} finally {
			screen.stop();
		}
	});

	it("selects a word on its line with a double click, keeps a path that wraps whole, and extends by words", async () => {
		const screen = new Screen(20, 6);
		try {
			await screen.show(block("open /usr/local/share/pi/themes.json now"), block("alpha beta gamma delta"));
			assert.deepStrictEqual(screen.tui.screen().slice(0, 4), [
				"open",
				"/usr/local/share/pi/",
				"themes.json now",
				"alpha beta gamma",
			]);
			assert.strictEqual(await screen.click([3, 2], 2), "/usr/local/share/pi/themes.json");
			assert.deepStrictEqual(screen.highlighted().slice(0, 3), ["", "/usr/local/share/pi/", "themes.json"]);
			await screen.input(press([7, 3]), release([7, 3]), press([7, 3]), drag([12, 3]));
			assert.strictEqual(screen.tui.host.hasActiveSelection(), true);
			await screen.input(release([12, 3]));
			assert.strictEqual(screen.copied.at(-1), "beta gamma");
			await screen.input(press([7, 3]), release([7, 3]), press([7, 3]), drag([1, 3]), release([1, 3]));
			assert.strictEqual(screen.copied.at(-1), "alpha beta");
		} finally {
			screen.stop();
		}
	});

	it("keeps the double-clicked word when the drag moves onto a marker or a margin beside the word", async () => {
		const screen = new Screen(22, 6);
		try {
			assert.deepStrictEqual((await screen.show(
				list(["- ", block("hello world")]),
				userMessage("again here"),
				box({ paddingLeft: 2 }, block("see /usr/local/share/pi/themes.json")),
			)).slice(0, 5), ["- hello world", " ❯ again here", "  see", "  /usr/local/share/pi/", "  themes.json"]);

			await screen.input(press([3, 0]), release([3, 0]), press([3, 0]), drag([0, 0]), release([0, 0]));
			assert.strictEqual(screen.copied.at(-1), "hello");
			await screen.input(press([5, 1]), release([5, 1]), press([5, 1]), drag([1, 1]), release([1, 1]));
			assert.strictEqual(screen.copied.at(-1), "again");
			await screen.input(press([4, 3]), release([4, 3]), press([4, 3]), drag([0, 4]), release([0, 4]));
			assert.strictEqual(screen.copied.at(-1), "/usr/local/share/pi/themes.json");
		} finally {
			screen.stop();
		}
	});

	it("selects a logical line with a triple click, without its markers, and extends by lines", async () => {
		const screen = new Screen(24, 8);
		try {
			await screen.show(
				block("a long paragraph that wraps over several rows"),
				codeBlock("", ["if (ok) {", "  return a + b;", "}"]),
				legacy(["legacy first row", "legacy second row"]),
			);
			assert.deepStrictEqual(screen.tui.screen(), [
				"a long paragraph that",
				"wraps over several rows",
				"```",
				"  if (ok) {",
				"    return a + b;",
				"  }",
				"```",
				"legacy first row",
			]);
			assert.strictEqual(await screen.click([3, 1], 3), "a long paragraph that wraps over several rows");
			assert.strictEqual(await screen.click([6, 4], 3), "  return a + b;");
			assert.deepStrictEqual(screen.highlighted()[4], "  return a + b;");
			await screen.input(press([6, 4]), release([6, 4]), press([6, 4]), release([6, 4]), press([6, 4]), drag([2, 5]));
			await screen.input(release([2, 5]));
			assert.strictEqual(screen.copied.at(-1), "  return a + b;\n}");
			assert.strictEqual(await screen.click([8, 7], 3), "legacy first row");
		} finally {
			screen.stop();
		}
	});

	it("takes quick clicks on empty space or an unselectable component one at a time", async () => {
		const screen = new Screen(30, 6);
		try {
			const clicks: number[] = [];
			const button = new AnsiComponentElement({
				render: () => ["[ fold ]"],
				invalidate: () => {},
				handleMouse: (event) => {
					if (event.type !== "click") return undefined;
					clicks.push(event.clickCount ?? 1);
					return { handled: true };
				},
			});
			assert.deepStrictEqual(await screen.show(block("hello world"), spacer(), box({ userSelect: "none" }, button)), [
				"hello world",
				"",
				"[ fold ]",
				"",
				"",
				"",
			]);
			assert.strictEqual(await screen.click([3, 2], 3), undefined);
			assert.deepStrictEqual(clicks, [1, 1, 1]);
			assert.strictEqual(await screen.click([5, 1], 3), undefined);
			assert.strictEqual(screen.tui.host.hasActiveSelection(), false);
			await screen.input(press([25, 0]), release([25, 0]), press([25, 0]), drag([8, 0]), release([8, 0]));
			assert.strictEqual(screen.copied.at(-1), "rld");
		} finally {
			screen.stop();
		}
	});

	it("selects nothing with a click whose listener changes the text under the pointer", async () => {
		const screen = new Screen(20, 6);
		try {
			const title = block("Edit file.ts");
			const row = box({}, title);
			row.addEventListener("click", () => {
				title.replaceChildren("Edit file.ts, opened");
				row.replaceChildren(title, block("- old line"), block("+ new line"));
			});
			await screen.show(box({}, block("question"), row, block("answer")));
			await screen.click([6, 1]);
			assert.deepStrictEqual(await screen.tui.draw(), [
				"question",
				"Edit file.ts, opened",
				"- old line",
				"+ new line",
				"answer",
				"",
			]);
			assert.deepStrictEqual(screen.highlighted(), ["", "", "", "", "", ""]);
			assert.deepStrictEqual(screen.copied, []);
		} finally {
			screen.stop();
		}
	});

	it("selects nothing with a click under which text moved while the button was held", async () => {
		const screen = new Screen(20, 6);
		try {
			const above = box({}, block("question"));
			await screen.show(box({}, above, block("first answer"), block("second answer")));
			await screen.input(press([2, 1]));
			above.append(block("one"), block("two"));
			await screen.tui.draw();
			await screen.input(release([2, 1]));
			assert.deepStrictEqual(screen.highlighted(), ["", "", "", "", "", ""]);
			assert.deepStrictEqual(screen.copied, []);
		} finally {
			screen.stop();
		}
	});

	it("opens the link under a click on native text and in a legacy component, but not after a drag", async () => {
		const screen = new Screen(40, 4);
		try {
			await screen.show(
				block("read the ", link("docs", "https://example.com/docs"), " first"),
				legacy(["see \x1b]8;;https://example.com/legacy\x07the legacy link\x1b]8;;\x07 too"]),
			);
			assert.strictEqual(await screen.click([10, 0]), undefined);
			assert.strictEqual(await screen.click([8, 1]), undefined);
			assert.deepStrictEqual(screen.opened, ["https://example.com/docs", "https://example.com/legacy"]);
			assert.strictEqual(await screen.select([9, 0], [11, 0]), "doc");
			assert.deepStrictEqual(screen.opened, ["https://example.com/docs", "https://example.com/legacy"]);
		} finally {
			screen.stop();
		}
	});

	it("writes a link's OSC 8 where the terminal is sent links, and opens the link under a click", async () => {
		const screen = new Screen(40, 2);
		try {
			await screen.show(block("read the ", link("docs", "https://example.com/docs"), " first"));
			assert.ok(screen.tui.writes.join("").includes("read the \x1b]8;;https://example.com/docs\x1b\\docs\x1b]8;;\x1b\\ first"));
			await screen.click([10, 0]);
			assert.deepStrictEqual(screen.opened, ["https://example.com/docs"]);
		} finally {
			screen.stop();
		}
	});

	it("opens the link under a click where the terminal is not sent links, and writes no OSC 8 for it", async () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: false });
		const screen = new Screen(40, 2);
		try {
			await screen.show(block("read the ", link("docs", "https://example.com/docs"), " first"));
			await screen.click([10, 0]);
			assert.deepStrictEqual(screen.opened, ["https://example.com/docs"]);
			assert.ok(!screen.tui.writes.join("").includes("\x1b]8;"));
		} finally {
			screen.stop();
			setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		}
	});

	it("opens the link under a click when its URL is too long for an OSC 8, and writes no OSC 8 for it", async () => {
		const url = `https://example.com/${"x".repeat(MAX_HYPERLINK_URL_LENGTH)}`;
		const screen = new Screen(40, 2);
		try {
			await screen.show(block("read the ", link("docs", url), " first"));
			await screen.click([10, 0]);
			assert.deepStrictEqual(screen.opened, [url]);
			assert.ok(!screen.tui.writes.join("").includes("\x1b]8;"));
		} finally {
			screen.stop();
		}
	});

	it("keeps a selection on a legacy component's words when an effect adds or removes empty rows above them", async () => {
		const screen = new Screen(30, 6);
		try {
			const unpinned = ["", "alpha", "beta"];
			const pinned = ["alpha", "beta"];
			let lines = unpinned;
			const body: Component = { render: () => lines, invalidate: () => {} };
			const header: Component = { render: () => (lines === pinned ? ["heading"] : []), invalidate: () => {} };
			let requested = unpinned;
			screen.tui.host.addLayoutEffect(() => {
				if (lines === requested) return;
				lines = requested;
				screen.tui.host.requestRender();
			});
			screen.tui.host.setLayoutRoot(
				new VStack([
					{ component: header, shrink: 0 },
					{ component: new LegacyScrollView(body), basis: 0, grow: 1 },
				]),
			);
			await screen.tui.start();
			assert.strictEqual(await screen.click([1, 1], 2), "alpha");
			requested = pinned;
			await screen.tui.draw();
			assert.strictEqual(await screen.copy(), "alpha");
			assert.deepStrictEqual(screen.highlighted().slice(0, 3), ["", "alpha", ""]);
			requested = unpinned;
			await screen.tui.draw();
			assert.strictEqual(await screen.copy(), "alpha");
		} finally {
			screen.stop();
		}
	});

	it("keeps a selection started in a box set to contain in it, ending on the box where the pointer leaves it", async () => {
		const screen = new Screen(20, 6);
		try {
			await screen.show(
				block("before the box"),
				contained(block("inside one"), block("inside two")),
				block("after the box"),
			);
			assert.strictEqual(await screen.select([2, 1], [5, 3]), "side one\ninside");
			assert.deepStrictEqual(screen.highlighted().slice(0, 4), ["", "side one", "inside", ""]);
			assert.strictEqual(await screen.select([2, 1], [5, 0]), "side");
			assert.strictEqual(await screen.select([2, 2], [19, 5]), "side two");
		} finally {
			screen.stop();
		}
	});

	it("ends a selection from outside a box set to contain at its edge, and takes all of it when extending across", async () => {
		const screen = new Screen(30, 6);
		try {
			await screen.show(
				contained(block("before the box"), contained(block("inside one"), block("inside two")), block("after the box")),
				block("outside"),
			);
			assert.strictEqual(await screen.select([7, 0], [4, 1]), "the box");
			assert.deepStrictEqual(screen.highlighted().slice(0, 3), ["the box", "", ""]);
			assert.strictEqual(await screen.select([7, 0], [4, 2]), "the box");
			assert.strictEqual(await screen.select([4, 3], [4, 2]), "after");
			assert.strictEqual(await screen.select([7, 0], [4, 4]), "the box\ninside one\ninside two\nafter");
			assert.deepStrictEqual(screen.highlighted().slice(0, 5), ["the box", "inside one", "inside two", "after", ""]);
		} finally {
			screen.stop();
		}
	});

	it("keeps a drag past a scroll view set to contain on the rows that show, and scrolls to extend it", async () => {
		const screen = new Screen(20, 10);
		try {
			const view = await showScrollView(screen, { follow: "end" }, "contain");
			assert.deepStrictEqual(screen.tui.screen(), ["question", ...lineTexts(13, 20), "footer"]);
			assert.strictEqual(await screen.select([2, 2], [2, 0]), "ne 13\nlin");
			assert.deepStrictEqual(screen.highlighted().slice(0, 3), ["", "ne 13", "lin"]);
			assert.strictEqual(await screen.select([2, 2], [3, 9]), ["ne 14", ...lineTexts(15, 19), "line"].join("\n"));

			await screen.input(press([2, 1]), drag([2, 0]));
			for (let frame = 0; frame < 50 && view.scrollTop > 10; frame++) await screen.tui.flush();
			await screen.input(release([2, 0]));
			const top = view.scrollTop;
			assert.ok(top <= 10 && top >= 5, `expected the view to scroll up a little, it is at ${top}`);
			const copied = screen.copied.at(-1);
			assert.strictEqual(copied, [`ne ${top + 1}`, ...lineTexts(top + 2, 12), "lin"].join("\n"));
			assert.strictEqual(screen.highlighted().slice(1, 14 - top).join("\n"), copied);
		} finally {
			screen.stop();
		}
	});

	it("lets a selection leave a scroll view that is not set to contain, taking the rows scrolled out of view", async () => {
		const screen = new Screen(20, 10);
		try {
			await showScrollView(screen, { follow: "end" });
			assert.strictEqual(await screen.select([2, 2], [3, 9]), ["ne 14", ...lineTexts(15, 20), "foot"].join("\n"));
			assert.strictEqual(await screen.select([2, 1], [3, 0]), ["stion", ...lineTexts(1, 12), "lin"].join("\n"));
		} finally {
			screen.stop();
		}
	});

	it("starts no selection from a press in a box set to none, and ends the selection there is", async () => {
		const screen = new Screen(30, 4);
		try {
			await screen.show(userMessage("short question"), box({ paddingLeft: 1, userSelect: "none" }, block("status line")));
			assert.strictEqual(await screen.select([4, 1], [12, 0]), undefined);
			assert.strictEqual(await screen.select([1, 0], [7, 0]), "short");
			assert.strictEqual(await screen.click([0, 1]), undefined);
			assert.deepStrictEqual(screen.highlighted().slice(0, 2), ["", ""]);
			assert.strictEqual(await screen.copy(), undefined);
		} finally {
			screen.stop();
		}
	});

	it("starts no selection from a press on a span, a text block or legacy lines set to none, or on what is inside them", async () => {
		const screen = new Screen(30, 5);
		try {
			const button = unselectable("[");
			button.append(new Span("x"), "] close");
			const status = block("status line");
			status.style.userSelect = "none";
			const lines = legacy(["legacy row"]);
			lines.style.userSelect = "none";
			assert.deepStrictEqual(
				(await screen.show(block("Pick a file", unselectable(" (esc)")), block(button), status, lines)).slice(0, 4),
				["Pick a file (esc)", "[x] close", "status line", "legacy row"],
			);
			const matrix: [string, Cell][] = [
				["a span", [13, 0]],
				["a span inside one set to none", [1, 1]],
				["a text block", [2, 2]],
				["legacy lines", [2, 3]],
			];
			for (const [name, from] of matrix) assert.strictEqual(await screen.select(from, [4, 0]), undefined, name);
			assert.strictEqual(await screen.select([0, 0], [29, 0]), "Pick a file");
			assert.strictEqual(await screen.select([29, 0], [2, 0]), "ck a file");
		} finally {
			screen.stop();
		}
	});

	it("starts a selection from a press on a decoration that lets the pointer through, at the text under it, and copies the text without it", async () => {
		const screen = new Screen(30, 3);
		try {
			const marker = new Span("❯ ");
			Object.assign(marker.style, { userSelect: "none", pointerEvents: "none" });
			await screen.show(
				box({ flexDirection: "row" }, decoration("● "), grow(block("one answer"))),
				block(marker, "first choice"),
			);
			assert.strictEqual(await screen.select([0, 0], [7, 0]), "one an");
			assert.strictEqual(await screen.select([1, 1], [6, 1]), "first");
			assert.strictEqual(await screen.select([0, 0], [29, 1]), "one answer\nfirst choice");
			assert.deepStrictEqual(screen.highlighted().slice(0, 2), ["one answer", "first choice"]);
		} finally {
			screen.stop();
		}
	});

	it("starts a selection from a press on a span set back to pointerEvents auto in a text block set to none, as from one on any span", async () => {
		const screen = new Screen(30, 2);
		try {
			const span = new Span("auto span");
			span.style.pointerEvents = "auto";
			const text = block("before ", span, " after");
			text.style.pointerEvents = "none";
			const value = new Span("value");
			Object.assign(value.style, { pointerEvents: "auto", userSelect: "text" });
			const label = block("label ", value, " end");
			Object.assign(label.style, { pointerEvents: "none", userSelect: "none" });
			assert.deepStrictEqual(
				(await screen.show(text, box({ userSelect: "none" }, label))).slice(0, 2),
				["before auto span after", "label value end"],
			);
			assert.strictEqual(await screen.select([9, 0], [15, 0]), "to span");
			assert.strictEqual(await screen.select([7, 1], [14, 1]), "alue");
			assert.strictEqual(await screen.select([2, 1], [14, 1]), undefined);
		} finally {
			screen.stop();
		}
	});

	it("selects the page text under a popover set to pointerEvents none from a press on it, and in a modal dialog set to none only from a press on a child set back to auto", async () => {
		const screen = new Screen(40, 8);
		try {
			const popover = new Popover();
			Object.assign(popover.style, { top: 0, left: 10 });
			popover.append(block("popover"));
			await screen.show(block("page text under the popover"), popover);
			popover.show();
			await screen.tui.draw();
			assert.strictEqual(await screen.select([11, 0], [16, 0]), undefined);
			popover.style.pointerEvents = "none";
			await screen.tui.draw();
			assert.strictEqual(await screen.select([11, 0], [16, 0]), "nder t");
			popover.close();

			const text = block("dialog text");
			const choice = block("auto choice");
			choice.style.pointerEvents = "auto";
			const dialog = new Dialog();
			dialog.style.pointerEvents = "none";
			dialog.append(text, choice);
			screen.root.append(dialog);
			dialog.showModal();
			await screen.tui.draw();
			const { x, y } = text.getBoundingClientRect();
			assert.strictEqual(await screen.select([x, y], [x + 5, y]), undefined);
			assert.strictEqual(screen.tui.host.hasActiveSelection(), false);
			assert.strictEqual(await screen.select([x + 5, y + 1], [x + 10, y + 1]), "choice");
		} finally {
			screen.stop();
		}
	});

	it("starts and ends a selection over text set to pointerEvents none where the pointer is, as Chrome does, since selecting does not read it", async () => {
		const screen = new Screen(30, 5);
		try {
			const none = (text: string): TextBlock => {
				const element = block(text);
				element.style.pointerEvents = "none";
				return element;
			};
			const span = new Span("auto span");
			span.style.pointerEvents = "auto";
			const mixed = block("before ", span, " after");
			mixed.style.pointerEvents = "none";
			assert.deepStrictEqual(
				(await screen.show(none("alpha beta gamma"), block("first line"), none("second none line"), block("third line"), mixed)).slice(0, 5),
				["alpha beta gamma", "first line", "second none line", "third line", "before auto span after"],
			);
			assert.strictEqual(await screen.select([8, 0], [15, 0]), "ta gamma");
			assert.strictEqual(await screen.select([3, 2], [9, 3]), "ond none line\nthird line");
			assert.strictEqual(await screen.select([2, 1], [8, 2]), "rst line\nsecond no");
			assert.strictEqual(await screen.select([4, 4], [21, 4]), "re auto span after");
		} finally {
			screen.stop();
		}
	});

	it("starts a selection from a press on a child set back to pointerEvents auto in a box set to contain and to none as from one on a child of any box set to contain, within that box", async () => {
		const screen = new Screen(30, 4);
		try {
			const child = block("auto child text");
			Object.assign(child.style, { pointerEvents: "auto", userSelect: "text" });
			const button = block("[ button ]");
			Object.assign(button.style, { pointerEvents: "auto", userSelect: "none" });
			const faded = contained(child, block("none child text"), button);
			faded.style.pointerEvents = "none";
			assert.deepStrictEqual(
				(await screen.show(box({ userSelect: "none" }, faded, block("text after the box")))).slice(0, 4),
				["auto child text", "none child text", "[ button ]", "text after the box"],
			);
			assert.strictEqual(await screen.select([5, 0], [29, 3]), "child text\nnone child text");
			assert.strictEqual(await screen.select([2, 1], [5, 0]), undefined);
			assert.strictEqual(await screen.select([2, 2], [5, 0]), undefined);
		} finally {
			screen.stop();
		}
	});

	it("starts a selection from a press on an absolutely positioned box set to pointerEvents none as from one on the row under it, as Chrome does", async () => {
		const screen = new Screen(40, 4);
		try {
			const short = block("short");
			short.style.width = 5;
			const overlay = block("overlay text");
			Object.assign(overlay.style, { position: "absolute", top: 0, left: 10, pointerEvents: "none" });
			assert.deepStrictEqual(
				(await screen.show(box({ flexDirection: "row" }, short, overlay), block("next line"))).slice(0, 2),
				["short     overlay text", "next line"],
			);
			assert.strictEqual(await screen.select([14, 0], [0, 0]), "short");
			assert.strictEqual(await screen.select([14, 0], [8, 1]), "overlay text\nnext line");
		} finally {
			screen.stop();
		}
	});

	it("leaves a selection from a child set back to pointerEvents auto in a modal dialog set to none as it is while a drag is over the rest of the dialog or its backdrop, as Chrome does over inert content", async () => {
		const screen = new Screen(40, 8);
		try {
			const child = block("auto child of the dialog");
			child.style.pointerEvents = "auto";
			const dialog = new Dialog();
			dialog.style.pointerEvents = "none";
			dialog.append(block("dialog text set to none"), child);
			await screen.show(block("page"));
			screen.root.append(dialog);
			dialog.showModal();
			await screen.tui.draw();
			const { x, y } = child.getBoundingClientRect();
			const above: Cell = [x + 5, y - 1];

			await screen.input(press([x, y]), drag([x + 2, y]), drag(above), release(above));
			await screen.input(press([x, y]), drag([x + 2, y]), drag([0, 7]), release([0, 7]));
			await screen.input(press([x, y]), drag([x + 2, y]), drag(above), drag([x + 7, y]), release([x + 7, y]));
			assert.deepStrictEqual(screen.copied, ["aut", "aut", "auto chi"]);
		} finally {
			screen.stop();
		}
	});

	it("starts a press beside a box set to contain in that box, at the nearest text", async () => {
		const screen = new Screen(40, 3);
		try {
			await screen.show(
				contained(
					box(
						{ flexDirection: "row" },
						box({ width: 2, flexShrink: 0 }),
						contained(block("first line"), block("second line")),
						box({ width: 2, flexShrink: 0 }),
					),
				),
			);
			assert.strictEqual(await screen.select([0, 1], [7, 1]), "second");
			assert.strictEqual(await screen.select([0, 0], [39, 0]), "first line");
			assert.deepStrictEqual(screen.highlighted().slice(0, 2), ["first line", ""]);
		} finally {
			screen.stop();
		}
	});

	it("selects in a box set to contain under one that is not selectable, and does not pass contain on", async () => {
		const screen = new Screen(20, 4);
		try {
			await screen.show(
				box({ userSelect: "none" }, block("a marker"), contained(block("first inner"), box({}, block("second inner")))),
			);
			assert.strictEqual(await screen.select([0, 0], [5, 2]), undefined);
			assert.strictEqual(await screen.select([0, 1], [5, 2]), "first inner\nsecond");
		} finally {
			screen.stop();
		}
	});

	it("keeps a double or triple click in a box set to contain, and the drag that extends it, in the box", async () => {
		const screen = new Screen(20, 4);
		try {
			await screen.show(
				block("outside above"),
				contained(block("first line"), block("second line")),
				block("outside below"),
			);
			assert.strictEqual(await screen.click([2, 1], 3), "first line");
			await screen.input(press([2, 1]), release([2, 1]), press([2, 1]), release([2, 1]), press([2, 1]), drag([2, 3]));
			await screen.input(release([2, 3]));
			assert.strictEqual(screen.copied.at(-1), "first line\nsecond line");
			await screen.input(press([2, 2]), release([2, 2]), press([2, 2]), drag([3, 0]), release([3, 0]));
			assert.strictEqual(screen.copied.at(-1), "first line\nsecond");
		} finally {
			screen.stop();
		}
	});

	it("copies the text around an open popover as if the popover were not there", async () => {
		const screen = new Screen(20, 6);
		try {
			const below = new Popover();
			below.append(block("under the first"));
			const between = new Popover();
			between.append(block("between"));
			Object.assign(between.style, { top: 5, left: 10 });
			const first = block("Alpha");
			await screen.show(below, first, between, block("Beta"));
			below.anchor = first;
			below.show();
			between.show();
			assert.deepStrictEqual((await screen.tui.draw()).slice(0, 2), ["Alpha", "under the first"]);
			assert.strictEqual(await screen.select([0, 0], [4, 0]), "Alpha");
			below.close();
			await screen.tui.draw();
			assert.strictEqual(await screen.select([0, 0], [3, 1]), "Alpha\nBeta");
		} finally {
			screen.stop();
		}
	});

	it("selects the text beside a block cut short with an ellipsis", async () => {
		const screen = new Screen(20, 2);
		try {
			const cut = block("hello wide world");
			Object.assign(cut.style, { width: 8, flexShrink: 0, textWrap: "nowrap", textOverflow: "ellipsis" });
			await screen.show(box({ flexDirection: "row", gap: 2 }, cut, block("RIGHT")));
			assert.strictEqual(screen.tui.screen()[0], "hello w…  RIGHT");
			assert.strictEqual(await screen.select([9, 0], [15, 0]), "RIGHT");
		} finally {
			screen.stop();
		}
	});

	it("selects the text of a dialog from a press in it, ending at its edge, and paints the selection over it", async (t) => {
		const screen = new Screen(30, 8);
		try {
			const dialog = new Dialog();
			dialog.append(block("first line"), block("second line"));
			await screen.show(...lineTexts(1, 12).map((text) => block(text)), dialog);
			dialog.showModal();
			assert.deepStrictEqual((await screen.tui.draw()).slice(3, 5), ["line 4   first line", "line 5   second line"]);

			assert.strictEqual(await screen.select([11, 3], [29, 7]), "rst line\nsecond line");
			assert.deepStrictEqual(screen.highlighted(), ["", "", "", "rst line", "second line", "", "", ""]);
			assert.strictEqual(await screen.select([12, 4], [0, 0]), "first line\nseco");
			assert.strictEqual(await screen.click([16, 3], 2), "line");
			assert.strictEqual(await screen.click([10, 3], 3), "first line");

			t.mock.timers.enable({ apis: ["setInterval"] });
			await screen.input(press([11, 3]), drag([11, 7]));
			t.mock.timers.tick(200);
			await screen.tui.draw();
			assert.strictEqual(screen.tui.host.viewportTop, 0);
			await screen.input(release([11, 7]));
			assert.strictEqual(screen.copied.at(-1), "rst line\nsec");
		} finally {
			screen.stop();
		}
	});

	it("ends the selection with a press on a dialog's backdrop and opens no link under it, and starts no selection there, in a popover, or from a press a pointerdown listener cancelled", async () => {
		const screen = new Screen(30, 8);
		try {
			const popover = new Popover();
			Object.assign(popover.style, { top: 0, left: 20 });
			popover.append(block("popover"));
			await screen.show(block("page ", link("text", "https://example.com/page")), popover);
			popover.show();
			await screen.tui.draw();
			assert.strictEqual(await screen.select([21, 0], [26, 0]), undefined);

			popover.close();
			const dialog = new Dialog();
			dialog.append(block("dialog text"));
			screen.root.append(dialog);
			dialog.showModal();
			assert.strictEqual((await screen.tui.draw())[3], "         dialog text");
			assert.strictEqual(await screen.select([9, 3], [14, 3]), "dialog");
			assert.strictEqual(await screen.select([0, 0], [15, 3]), undefined);
			assert.strictEqual(screen.tui.host.hasActiveSelection(), false);
			assert.deepStrictEqual(screen.highlighted(), Array(8).fill(""));
			await screen.click([6, 0]);
			assert.deepStrictEqual([screen.opened, dialog.open], [[], true]);
			dialog.addEventListener("pointerdown", (event) => event.preventDefault(), { once: true });
			assert.strictEqual(await screen.select([9, 3], [14, 3]), undefined);
			assert.deepStrictEqual(screen.highlighted(), Array(8).fill(""));
			assert.strictEqual(await screen.select([9, 3], [14, 3]), "dialog");
		} finally {
			screen.stop();
		}
	});

	it("sends a click in a dialog to its elements and to none of the components under it", async () => {
		const screen = new Screen(30, 8);
		try {
			const clicks: string[] = [];
			const page = box({}, ...lineTexts(1, 8).map((text) => block(text)));
			const dialog = new Dialog();
			dialog.append(block("dialog text"));
			dialog.addEventListener("click", () => clicks.push("dialog"));
			page.append(dialog);
			const component: DomComponent = {
				[DOM_ELEMENT]: () => page,
				render: () => [],
				invalidate: () => {},
				handleMouse: (event) => {
					if (event.type === "click") clicks.push("component");
					return undefined;
				},
			};
			screen.tui.host.setLayoutRoot(component);
			await screen.tui.start();
			dialog.showModal();
			await screen.tui.draw();
			await screen.click([12, 3]);
			assert.deepStrictEqual(clicks, ["dialog"]);
		} finally {
			screen.stop();
		}
	});

	it("drops the selection in a dialog that closes, also when the dialog stays in the document to open again", async () => {
		const screen = new Screen(30, 8);
		try {
			const dialog = new Dialog();
			dialog.append(block("dialog text"));
			await screen.show(block("page text"), dialog);
			dialog.showModal();
			assert.strictEqual((await screen.tui.draw())[3], "         dialog text");
			assert.strictEqual(await screen.select([9, 3], [14, 3]), "dialog");
			dialog.close();
			await screen.tui.draw();
			assert.strictEqual(screen.tui.host.hasActiveSelection(), false);
			dialog.showModal();
			await screen.tui.draw();
			assert.deepStrictEqual(screen.highlighted(), Array(8).fill(""));
			assert.strictEqual(await screen.copy(), undefined);

			await screen.click([10, 3]);
			dialog.close();
			await screen.tui.draw();
			dialog.showModal();
			await screen.tui.draw();
			assert.strictEqual(await screen.click([10, 3]), undefined);
		} finally {
			screen.stop();
		}
	});

	it("selects and copies while a view was told to scroll out of its content, before the next layout corrects it", async () => {
		for (const scroll of [Number.MAX_SAFE_INTEGER, Number.POSITIVE_INFINITY, Number.NaN, -5]) {
			const screen = new Screen(20, 6);
			try {
				const view = new ScrollView();
				Object.assign(view.style, { height: 4, flexShrink: 0, overflowX: "auto" });
				view.append(...lineTexts(1, 10).map((text) => block(text)));
				await screen.show(view, block("after"));
				const { terminal } = screen.tui;
				terminal.sendInput(press([0, 0]));
				terminal.sendInput(drag([5, 1]));
				view.scrollTop = scroll;
				view.scrollLeft = scroll;
				terminal.sendInput(drag([4, 1]));
				terminal.sendInput(drag([5, 1]));
				terminal.sendInput(release([5, 1]));
				await screen.tui.draw();
				const expectedLines = scroll > 0 ? lineTexts(1, 8).join("\n") : lineTexts(1, 2).join("\n");
				assert.strictEqual(screen.copied.length, 1, `scrolled to ${scroll}`);
				assert.strictEqual(screen.copied[0], expectedLines, `scrolled to ${scroll}`);
				await screen.tui.draw();
				assert.strictEqual(Number.isFinite(view.scrollTop) && view.scrollTop >= 0, true, `recovered scrollTop for ${scroll}`);
				assert.strictEqual(Number.isFinite(view.scrollLeft) && view.scrollLeft >= 0, true, `recovered scrollLeft for ${scroll}`);
			} finally {
				screen.stop();
			}
		}
	});

	it("dispatches non-bubbling selectionchange on TuiDocument when page selection changes, without duplicates", async () => {
		const screen = new Screen(40, 4);
		try {
			const first = block("alpha beta gamma");
			const second = block("delta epsilon");
			await screen.show(first, second);

			const events: Array<{ targetIsDoc: boolean; bubbles: boolean; active: boolean }> = [];
			screen.tui.document.addEventListener("selectionchange", (event) => {
				events.push({
					targetIsDoc: event.target === screen.tui.document && event.currentTarget === screen.tui.document,
					bubbles: event.bubbles,
					active: screen.tui.host.hasActiveSelection(),
				});
			});

			await screen.click([0, 0]);
			assert.strictEqual(events.length, 0);

			await screen.input(press([0, 0]), drag([4, 0]));
			assert.deepStrictEqual(events, [{ targetIsDoc: true, bubbles: false, active: true }]);
			await screen.input(drag([4, 0]), release([4, 0]));
			assert.strictEqual(events.length, 1);

			await screen.click([7, 0], 2);
			assert.strictEqual(events.at(-1)!.active, true);
			const afterWord = events.length;

			await screen.click([7, 0], 1);
			assert.strictEqual(events.length, afterWord + 1);

			const beforeRemove = events.length;
			first.remove();
			assert.strictEqual(events.length, beforeRemove + 1);
			assert.deepStrictEqual(events.at(-1), { targetIsDoc: true, bubbles: false, active: false });
			await screen.tui.draw();

			await screen.select([0, 0], [4, 0]);
			const afterSelect = events.length;
			assert.strictEqual(events.at(-1)!.active, true);
			await screen.click([15, 0]);
			assert.strictEqual(events.length, afterSelect + 1);
			assert.strictEqual(events.at(-1)!.active, false);
		} finally {
			screen.stop();
		}
	});

	it("preserves and shifts Live Range offsets across TextBlock prepend, append, and Span mutations", async () => {
		const screen = new Screen(40, 4);
		try {
			const mid = new Span("world");
			const line = block("Hello ", mid, "!");
			await screen.show(line);

			assert.strictEqual(await screen.select([6, 0], [10, 0]), "world");

			line.append(" tail");
			assert.strictEqual(await screen.copy(), "world");

			line.prepend(">> ");
			await screen.tui.draw();
			assert.strictEqual(await screen.copy(), "world");
			assert.deepStrictEqual(screen.highlighted()[0], "world");

			mid.before("[");
			mid.after("]");
			await screen.tui.draw();
			assert.strictEqual(await screen.copy(), "world");
			assert.deepStrictEqual(screen.highlighted()[0], "world");

			mid.remove();
			assert.strictEqual(await screen.copy(), undefined);
			assert.strictEqual(screen.tui.host.hasActiveSelection(), false);
		} finally {
			screen.stop();
		}
	});

	it("keeps the selected characters selected through edits beside them and between them, as Chrome does", async () => {
		const edits: {
			text: readonly (string | { span: string })[];
			select: string;
			edit: (line: TextBlock, span: Span) => void;
			selected: string;
		}[] = [
			{ text: ["hello world"], select: "world", edit: (line) => line.append(" again"), selected: "world" },
			{ text: ["hello world"], select: "hello", edit: (line) => line.prepend("oh, "), selected: "hello" },
			{ text: ["say ", { span: "hello" }], select: "hello", edit: (_, span) => span.before("loud "), selected: "hello" },
			{ text: ["say hello", { span: " now" }], select: "hello", edit: (_, span) => span.before("!"), selected: "hello" },
			{ text: ["hell", { span: "o" }], select: "hello", edit: (_, span) => span.before("X"), selected: "hellXo" },
			{ text: ["hel", { span: "l" }, "o"], select: "hello", edit: (_, span) => span.remove(), selected: "helo" },
			{
				text: ["we ", { span: "really " }, "ate"],
				select: "we really a",
				edit: (_, span) => span.remove(),
				selected: "we a",
			},
		];
		for (const { text, select, edit, selected } of edits) {
			const screen = new Screen(40, 2);
			try {
				const span = new Span();
				const line = block(
					...text.map((part) => {
						if (typeof part === "string") return part;
						span.textContent = part.span;
						return span;
					}),
				);
				await screen.show(line);
				const start = line.textContent.indexOf(select);
				assert.strictEqual(await screen.select([start, 0], [start + select.length - 1, 0]), select);
				edit(line, span);
				await screen.tui.draw();
				assert.strictEqual(await screen.copy(), selected);
				assert.strictEqual(screen.highlighted()[0], selected);
			} finally {
				screen.stop();
			}
		}
	});

	it("ends a selection whose text is replaced, whatever the new text has in common with it, as Chrome does", async () => {
		const replacements: [text: string, select: string, next: string][] = [
			["hello world", "world", "hello brave world"],
			["delete the file", "the file", "keep the file"],
			["Copied 3 files", "Copied", "Copied nothing"],
			["hello", "hello", "hello!"],
		];
		for (const inSpan of [false, true]) {
			for (const [text, select, next] of replacements) {
				const screen = new Screen(40, 2);
				try {
					const target = inSpan ? new Span(text) : new TextBlock(text);
					await screen.show(target instanceof Span ? block(target) : target);
					const start = text.indexOf(select);
					assert.strictEqual(await screen.select([start, 0], [start + select.length - 1, 0]), select);
					target.textContent = next;
					assert.strictEqual(screen.tui.host.hasActiveSelection(), false, `${text} -> ${next}`);
					assert.strictEqual((await screen.tui.draw())[0], next);
					assert.strictEqual(await screen.copy(), undefined, `${text} -> ${next}`);
					assert.strictEqual(screen.highlighted()[0], "");
				} finally {
					screen.stop();
				}
			}
		}
	});

	it("moves the end of a selection whose text is replaced to the start of the replacement, and leaves the other end", async () => {
		const screen = new Screen(40, 2);
		try {
			const span = new Span("world");
			await screen.show(block("hello ", span, " again"));
			assert.strictEqual(await screen.select([0, 0], [8, 0]), "hello wor");
			span.textContent = "there";
			await screen.tui.draw();
			assert.strictEqual(await screen.copy(), "hello ");

			assert.strictEqual(await screen.select([8, 0], [16, 0]), "ere again");
			span.textContent = "you";
			await screen.tui.draw();
			assert.strictEqual(await screen.copy(), "you again");
			assert.strictEqual(screen.highlighted()[0], "you again");
		} finally {
			screen.stop();
		}
	});

	it("preserves selection on prefix text when streamed Markdown closes **bold** formatting", async () => {
		const screen = new Screen(40, 4);
		try {
			const markdown = new Markdown("Hello **wor", 0, 0, defaultMarkdownTheme);
			await screen.show(markdown[DOM_ELEMENT]());
			assert.strictEqual(screen.tui.screen()[0], "Hello **wor");

			assert.strictEqual(await screen.select([0, 0], [4, 0]), "Hello");
			let selectionChanges = 0;
			screen.tui.document.addEventListener("selectionchange", () => selectionChanges++);

			for (const next of ["Hello **worl", "Hello **world", "Hello **world*", "Hello **world**"]) {
				markdown.setText(next);
				assert.strictEqual(await screen.copy(), "Hello", `synchronously after ${JSON.stringify(next)}`);
				await screen.tui.draw();
				assert.deepStrictEqual(screen.highlighted()[0], "Hello", `highlighted after ${JSON.stringify(next)}`);
			}
			assert.strictEqual(screen.tui.screen()[0], "Hello world");
			assert.strictEqual(screen.tui.cell(6, 0).bold, true);
			assert.strictEqual(selectionChanges, 0);
		} finally {
			screen.stop();
		}
	});

	it("keeps text selected in streamed Markdown while more of its block is written after it", async () => {
		const streams: [text: string, select: string, next: readonly string[]][] = [
			["Hello wor", "wor", ["Hello world", "Hello world, and", "Hello world, and **mo", "Hello world, and **more**", "Hello world, and **more**\n\nNext"]],
			["See **bold** te", "bold", ["See **bold** text", "See **bold** text and `co", "See **bold** text and `code`"]],
			["- one\n- tw", "tw", ["- one\n- two", "- one\n- two **th", "- one\n- two **three**", "- one\n- two **three**\n- four"]],
			["> quo", "quo", ["> quoted", "> quoted text", "> quoted text\n\nafter"]],
			["| a | b |\n| --- | --- |\n| on", "on", ["| a | b |\n| --- | --- |\n| one", "| a | b |\n| --- | --- |\n| one | tw"]],
			["```\nconst x", "const x", ["```\nconst x = 1;", "```\nconst x = 1;\nconst y", "```\nconst x = 1;\nconst y = 2;\n```"]],
		];
		for (const [text, select, next] of streams) {
			const screen = new Screen(40, 12);
			try {
				const markdown = new Markdown(text, 0, 0, defaultMarkdownTheme);
				const rows = await screen.show(markdown[DOM_ELEMENT]());
				const y = rows.findIndex((row) => row.includes(select));
				const x = rows[y]!.indexOf(select);
				assert.strictEqual(await screen.select([x, y], [x + select.length - 1, y]), select);
				for (const more of next) {
					markdown.setText(more);
					await screen.tui.draw();
					assert.strictEqual(await screen.copy(), select, more);
					assert.strictEqual(screen.highlighted().join(""), select, more);
				}
			} finally {
				screen.stop();
			}
		}
	});

	it("ends a selection in Markdown whose text becomes another one with the same end", async () => {
		const screen = new Screen(40, 4);
		try {
			const markdown = new Markdown("delete the file", 0, 0, defaultMarkdownTheme);
			await screen.show(markdown[DOM_ELEMENT]());
			assert.strictEqual(await screen.select([7, 0], [14, 0]), "the file");
			markdown.setText("keep the file");
			assert.strictEqual((await screen.tui.draw())[0], "keep the file");
			assert.strictEqual(await screen.copy(), undefined);
			assert.strictEqual(screen.highlighted()[0], "");
		} finally {
			screen.stop();
		}
	});
});
