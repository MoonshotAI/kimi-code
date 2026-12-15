import { type ParsedLine, parseAnsiLine } from "../dom/ansi-line.ts";
import { spansFromAnsi } from "../dom/ansi-style.ts";
import {
	appendChildren,
	Box,
	type BoxHooks,
	CellCanvas,
	detach,
	type Element,
	hooksSymbol,
	insertChild,
	layoutSymbol,
	type PaintContext,
} from "../dom/element.ts";
import { intrinsicWidth, naturalHeight } from "../dom/layout.ts";
import { replaceTextWhileLayingOut, Span, TextBlock } from "../dom/text.ts";
import { visibleWidth } from "../utils.ts";

type InlineNode = Span | string;

/** The strings and spans that show lines of ANSI text, each line starting unstyled, joined by line breaks. */
export function inlineNodesOf(lines: readonly string[]): InlineNode[] {
	const nodes: InlineNode[] = [];
	for (const [index, line] of lines.entries()) {
		if (index > 0) nodes.push("\n");
		for (const node of spansFromAnsi(line)) nodes.push(node);
	}
	return nodes;
}

function hasText(nodes: readonly InlineNode[]): boolean {
	return nodes.some((node) => (typeof node === "string" ? node : node.textContent) !== "");
}

/** Empty rows, such as the blank line after a paragraph. */
export class BlankRows extends Box {
	constructor(count: number) {
		super();
		this.style.height = count;
	}
}

/**
 * Lines of ANSI text as a TextBlock, or as blank rows when they show no text: a TextBlock without text takes no
 * rows, while each of those lines takes one.
 */
export function linesElement(lines: readonly string[]): TextBlock | BlankRows {
	const nodes = inlineNodesOf(lines);
	if (!hasText(nodes)) return new BlankRows(lines.length);
	const block = new TextBlock();
	block.append(...nodes);
	return block;
}

/** Shows `lines` in a block linesElement() made, or returns false when they show no text and need blank rows. */
export function updateLinesElement(block: TextBlock, lines: readonly string[]): boolean {
	const nodes = inlineNodesOf(lines);
	if (!hasText(nodes)) return false;
	replaceTextWhileLayingOut(block, nodes);
	return true;
}

/**
 * Makes `children` the children of the box, moving only the ones that are not already in place, and without asking
 * the document for a frame: the box is built while the frame that shows it is being laid out.
 */
export function setChildren(box: Box, children: readonly Element[]): void {
	const current = box[layoutSymbol].children;
	if (current.length === children.length && children.every((child, index) => current[index] === child)) return;
	if (current.length === 0) {
		for (const child of children) detach(child);
		appendChildren(box, children);
		return;
	}
	const kept = new Set(children);
	for (const child of [...current]) {
		if (!kept.has(child)) detach(child);
	}
	for (const [index, child] of children.entries()) {
		if (current[index] === child) continue;
		detach(child);
		insertChild(box, child, index);
	}
}

/** Paints a line of ANSI text, made for the width it is laid out at, on each of its rows. Nothing in it is text. */
export class AnsiRule extends CellCanvas {
	static override readonly reportsLayoutChanges = true;
	private readonly lineAt: (width: number) => string;
	private parsedWidth = -1;
	private parsed: ParsedLine | undefined;

	constructor(lineAt: (width: number) => string) {
		super();
		this.lineAt = lineAt;
		this.style.userSelect = "none";
	}

	protected override measureWidth(width: number): number {
		return visibleWidth(this.lineAt(width));
	}

	protected override measureHeight(): number {
		return 1;
	}

	protected override paint(context: PaintContext): void {
		if (this.parsedWidth !== context.width || !this.parsed) {
			this.parsed = parseAnsiLine(this.lineAt(context.width));
			this.parsedWidth = context.width;
		}
		const { visible } = context;
		for (let y = visible.y; y < visible.y + visible.height; y++) context.writeLine(this.parsed, 0, y);
	}
}

/**
 * Shows the first of its children whose minimum width its own width reaches, or else the last one. It chooses as
 * it is measured and laid out, so the choice follows the width in the same frame.
 */
export class WidthSwitch extends Box {
	override readonly [hooksSymbol]: BoxHooks = {
		naturalHeight: (width) => naturalHeight(this.choose(width), width),
		intrinsicWidth: (width) => intrinsicWidth(this.choose(width), width),
		beforeLayout: (rect) => {
			const chosen = this.choose(rect.width);
			for (const [element] of this.choices) element[layoutSymbol].hidden = element !== chosen;
		},
	};

	private readonly choices: readonly (readonly [element: Element, minWidth: number])[];

	constructor(choices: readonly (readonly [element: Element, minWidth: number])[]) {
		super();
		this.choices = choices;
		this.append(...choices.map(([element]) => element));
	}

	private choose(width: number): Element {
		return (this.choices.find(([, minWidth]) => width >= minWidth) ?? this.choices.at(-1)!)[0];
	}
}

/** Narrowest quote that keeps its bar: the bar, the space after it and one column of text. */
const BARRED_QUOTE_WIDTH = 3;

/**
 * A quote: a bar beside its blocks. Where the bar and the space after it would leave no column for the text, the quote
 * leaves them out and its blocks take the whole width, as the rendered quote does.
 */
export class MarkdownQuote extends Box {
	override readonly [hooksSymbol]: BoxHooks = {
		naturalHeight: (width) => naturalHeight(this.content, quoteContentWidth(width)),
		intrinsicWidth: (width) => {
			const inner = quoteContentWidth(width);
			return width - inner + intrinsicWidth(this.content, inner);
		},
		beforeLayout: (rect) => {
			const border = rect.width >= BARRED_QUOTE_WIDTH ? "solid" : "none";
			const node = this[layoutSymbol];
			// Moving the content sideways keeps its width, and a column places its children again only at a new width.
			if (node.style.borderLeftStyle !== border) node.flowWidth = -1;
			node.style.borderLeftStyle = border;
			node.style.paddingLeft = border === "solid" ? 1 : 0;
		},
	};
	private readonly content = new Box();

	constructor(blocks: readonly Element[]) {
		super();
		this.content.append(...blocks);
		this.append(this.content);
	}
}

function quoteContentWidth(width: number): number {
	return width >= BARRED_QUOTE_WIDTH ? width - 2 : width;
}

function bar(text: string, lineStyle: (line: string) => string): AnsiRule {
	const rule = new AnsiRule(() => lineStyle(text));
	rule.style.width = visibleWidth(text);
	rule.style.flexShrink = 0;
	return rule;
}

/**
 * A table: each row a box laid out as a row, with a TextBlock per cell between the vertical borders. The column
 * widths come from `columnWidths` for the width the table is laid out at, and the borders are drawn to match.
 */
export class MarkdownTable extends Box {
	override readonly [hooksSymbol]: BoxHooks = {
		naturalHeight: (width) => this.heightAt(width),
		intrinsicWidth: (width) => this.widthAt(width),
		beforeLayout: (rect) => {
			const widths = this.columnWidths(rect.width) ?? [];
			for (const row of this.cells) {
				for (const [index, cell] of row.entries()) cell[layoutSymbol].style.width = widths[index] ?? 0;
			}
		},
	};
	private readonly cells: TextBlock[][];
	private readonly columnWidths: (width: number) => readonly number[] | undefined;

	/**
	 * `rows` holds the ANSI text of each cell, the header row first, and `lineStyle` styles each row's line of
	 * text, borders included.
	 */
	constructor(
		rows: readonly (readonly string[])[],
		columnWidths: (width: number) => readonly number[] | undefined,
		lineStyle: (line: string) => string,
	) {
		super();
		this.columnWidths = columnWidths;
		this.cells = rows.map((row) =>
			row.map((text) => {
				const cell = new TextBlock();
				cell.append(...inlineNodesOf([lineStyle(text)]));
				cell.style.flexShrink = 0;
				return cell;
			}),
		);
		const border = (left: string, middle: string, right: string): AnsiRule =>
			new AnsiRule((width) => {
				const cells = (this.columnWidths(width) ?? []).map((cellWidth) => "─".repeat(cellWidth));
				return lineStyle(`${left}─${cells.join(`─${middle}─`)}─${right}`);
			});
		this.append(border("┌", "┬", "┐"));
		for (const [index, cells] of this.cells.entries()) {
			if (index > 1) this.append(border("├", "┼", "┤"));
			const row = new Box();
			row.style.flexDirection = "row";
			for (const [column, cell] of cells.entries()) row.append(bar(column === 0 ? "│ " : " │ ", lineStyle), cell);
			row.append(bar(" │", lineStyle));
			this.append(row);
			// A separator always follows the header, even when the table has no rows under it.
			if (index === 0) this.append(border("├", "┼", "┤"));
		}
		this.append(border("└", "┴", "┘"));
	}

	private heightAt(width: number): number {
		const widths = this.columnWidths(width);
		if (!widths) return 0;
		// The borders around the table, the one under the header, and one between each pair of rows under it.
		let height = 3 + Math.max(0, this.cells.length - 2);
		for (const row of this.cells) {
			height += row.reduce((tallest, cell, index) => Math.max(tallest, naturalHeight(cell, widths[index]!)), 1);
		}
		return height;
	}

	private widthAt(width: number): number {
		const widths = this.columnWidths(width);
		// "│ " before the first cell, " │ " between two, and " │" after the last.
		return widths ? widths.reduce((sum, cellWidth) => sum + cellWidth, 3 * widths.length + 1) : 0;
	}
}

function fenceBlock(): TextBlock {
	const block = new TextBlock();
	block.style.userSelect = "none";
	return block;
}

/**
 * A fenced code block: the fences, which are not text, and the code, each line of which starts with a margin that
 * is not text either. A long line wraps to the left edge, under its margin.
 */
export class CodeBlockElement extends Box {
	private readonly opening = fenceBlock();
	private readonly code = new TextBlock();
	private readonly closing = fenceBlock();

	constructor() {
		super();
		this.append(this.opening, this.code, this.closing);
	}

	/** Each of `lines` holds the ANSI text of a code line's margin and of its code. */
	update(opening: string, lines: readonly (readonly [margin: string, code: string])[], closing: string): void {
		replaceTextWhileLayingOut(this.opening, spansFromAnsi(opening));
		replaceTextWhileLayingOut(this.closing, spansFromAnsi(closing));
		const nodes: InlineNode[] = [];
		for (const [index, [margin, code]] of lines.entries()) {
			if (index > 0) nodes.push("\n");
			if (margin !== "") {
				const span = new Span();
				span.style.userSelect = "none";
				span.append(...spansFromAnsi(margin));
				nodes.push(span);
			}
			nodes.push(...spansFromAnsi(code));
		}
		this.code[layoutSymbol].style.minHeight = lines.length;
		replaceTextWhileLayingOut(this.code, nodes);
	}
}
