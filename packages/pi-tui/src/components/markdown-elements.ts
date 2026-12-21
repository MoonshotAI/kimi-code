import { type ParsedLine, parseAnsiLine } from "../dom/ansi-line.ts";
import { spansFromAnsi } from "../dom/ansi-style.ts";
import {
	appendChildren,
	Box,
	type BoxHooks,
	CellCanvas,
	detach,
	type Element,
	ensureExtras,
	hooksSymbol,
	insertChild,
	invalidateLayout,
	layoutSymbol,
	leaveTopLayerIfRemoved,
	type PaintContext,
	rootOf,
} from "../dom/element.ts";
import { intrinsicWidth, naturalHeight } from "../dom/layout.ts";
import { moveTextWhileLayingOut, replaceTextWhileLayingOut, Span, TextBlock } from "../dom/text.ts";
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

/**
 * Shows what `fresh` shows in `old` and returns old, or returns fresh where old is another kind of element. Old keeps
 * each of its elements that fresh has one of the same kind for, with fresh's text and style, so text selected in them
 * stays selected while their block streams in, as a browser keeps a selection in the nodes an update changes.
 */
export function keepElements(old: Element, fresh: Element): Element {
	if (old.constructor !== fresh.constructor) return fresh;
	if (old instanceof MarkdownTable && fresh instanceof MarkdownTable) return old.take(fresh) ? old : fresh;
	if (old instanceof WidthSwitch && fresh instanceof WidthSwitch) return old.take(fresh) ? old : fresh;
	if (old instanceof MarkdownQuote && fresh instanceof MarkdownQuote) old.take(fresh);
	else if (old instanceof AnsiRule && fresh instanceof AnsiRule) old.take(fresh);
	else if (old instanceof TextBlock && fresh instanceof TextBlock) {
		takeStyle(old, fresh);
		moveTextWhileLayingOut(fresh, old);
	} else if (old instanceof Box && fresh instanceof Box) {
		takeStyle(old, fresh);
		keepChildren(old, fresh);
	} else {
		return fresh;
	}
	return old;
}

/**
 * Makes the children of `fresh` the box's, keeping for each the box's own child of the same kind that comes as many
 * children of that kind in. Counting by kind keeps each item of a list that becomes loose, which puts blank rows
 * between them.
 */
function keepChildren(box: Box, fresh: Box): void {
	const own = new Map<unknown, Element[]>();
	for (const child of box.children) {
		const same = own.get(child.constructor);
		if (same) same.push(child);
		else own.set(child.constructor, [child]);
	}
	const counts = new Map<unknown, number>();
	setChildren(
		box,
		fresh.children.map((child) => {
			const count = counts.get(child.constructor) ?? 0;
			counts.set(child.constructor, count + 1);
			const kept = own.get(child.constructor)?.[count];
			return kept ? keepElements(kept, child) : child;
		}),
	);
}

/** Gives the element the style and copy prefix of `fresh`, and marks it to be laid out again if its style changes. */
function takeStyle(element: Element, fresh: Element): void {
	const node = element[layoutSymbol];
	const style = node.style;
	const next = fresh[layoutSymbol].style;
	const copyPrefix = fresh[layoutSymbol].extras?.copyPrefix;
	if (copyPrefix !== node.extras?.copyPrefix) ensureExtras(node).copyPrefix = copyPrefix;
	const keys = Object.keys(style);
	if (
		keys.length === Object.keys(next).length &&
		keys.every((key) => Reflect.get(style, key) === Reflect.get(next, key))
	) {
		return;
	}
	for (const key of keys) Reflect.deleteProperty(style, key);
	Object.assign(style, next);
	node.firstDirtyChild = 0;
	invalidateLayout(element);
}

/**
 * Makes `children` the children of the box, moving only the ones that are not already in place, and without asking
 * the document for a frame: the box is built while the frame that shows it is being laid out.
 */
export function setChildren(box: Box, children: readonly Element[]): void {
	const current = box[layoutSymbol].children;
	if (current.length === children.length && children.every((child, index) => current[index] === child)) return;
	if (current.length === 0) {
		let oldRoots: Set<Element> | undefined;
		for (const child of children) {
			if (child.parent) (oldRoots ??= new Set()).add(rootOf(child));
			detach(child, false);
		}
		appendChildren(box, children);
		if (oldRoots) for (const oldRoot of oldRoots) leaveTopLayerIfRemoved(oldRoot);
		return;
	}
	const kept = new Set(children);
	for (const child of [...current]) {
		if (!kept.has(child)) detach(child);
	}
	let oldRoots: Set<Element> | undefined;
	for (const [index, child] of children.entries()) {
		if (current[index] === child) continue;
		if (child.parent) (oldRoots ??= new Set()).add(rootOf(child));
		detach(child, false);
		insertChild(box, child, index);
	}
	if (oldRoots) for (const oldRoot of oldRoots) leaveTopLayerIfRemoved(oldRoot);
}

/** Paints a line of ANSI text, made for the width it is laid out at, on each of its rows. Nothing in it is text. */
export class AnsiRule extends CellCanvas {
	static override readonly reportsLayoutChanges = true;
	private lineAt: (width: number) => string;
	private parsedWidth = -1;
	private parsed: ParsedLine | undefined;

	constructor(lineAt: (width: number) => string) {
		super();
		this.lineAt = lineAt;
		this.style.userSelect = "none";
	}

	/** Paints the line of `fresh` from now on. */
	take(fresh: AnsiRule): void {
		this.lineAt = fresh.lineAt;
		takeStyle(this, fresh);
		this.redraw();
	}

	/** Measures and paints the line again, for a line that changes while the width it is laid out at stays. */
	redraw(): void {
		this.parsed = undefined;
		invalidateLayout(this);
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

	private choices: readonly (readonly [element: Element, minWidth: number])[];

	constructor(choices: readonly (readonly [element: Element, minWidth: number])[]) {
		super();
		this.choices = choices;
		this.append(...choices.map(([element]) => element));
	}

	/**
	 * Shows the choices of `fresh`, keeping each of these that fresh has one of the same kind in place of. Returns false,
	 * and changes nothing, when fresh has another number of choices.
	 */
	take(fresh: WidthSwitch): boolean {
		if (fresh.choices.length !== this.choices.length) return false;
		this.choices = fresh.choices.map(
			([element, minWidth], index) => [keepElements(this.choices[index]![0], element), minWidth] as const,
		);
		setChildren(
			this,
			this.choices.map(([element]) => element),
		);
		// The minimum widths may differ, which changes the choice a width shows.
		this[layoutSymbol].firstDirtyChild = 0;
		invalidateLayout(this);
		return true;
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

	/** Shows the blocks of `fresh` in this quote's, keeping those of the same kind, with the color of fresh's bar. */
	take(fresh: MarkdownQuote): void {
		this[layoutSymbol].style.borderLeftColor = fresh[layoutSymbol].style.borderLeftColor;
		keepElements(this.content, fresh.content);
		invalidateLayout(this);
	}
}

function quoteContentWidth(width: number): number {
	return width >= BARRED_QUOTE_WIDTH ? width - 2 : width;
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
	private readonly cells: (readonly TextBlock[])[] = [];
	private columnWidths: (width: number) => readonly number[] | undefined;
	private lineStyle: (line: string) => string;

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
		this.lineStyle = lineStyle;
		this.append(this.border("┌", "┬", "┐"), this.border("└", "┴", "┘"));
		for (const row of rows) {
			this.addRow(
				row.map((text) => {
					const cell = new TextBlock();
					cell.append(...inlineNodesOf([lineStyle(text)]));
					cell.style.flexShrink = 0;
					return cell;
				}),
			);
		}
	}

	/**
	 * Shows the cells of `fresh`, a table of the same columns, in this table's cells, adding the rows that fresh has
	 * after them and removing those it has not. Returns false, and changes nothing, when fresh has other columns.
	 */
	take(fresh: MarkdownTable): boolean {
		if (fresh.cells[0]?.length !== this.cells[0]?.length) return false;
		this.columnWidths = fresh.columnWidths;
		this.lineStyle = fresh.lineStyle;
		// A line streamed under a table is a row of it until it turns out to start a block, such as "```".
		while (this.cells.length > fresh.cells.length) this.removeLastRow();
		for (const [index, cells] of fresh.cells.entries()) {
			const own = this.cells[index];
			if (!own) this.addRow(cells);
			else for (const [column, cell] of cells.entries()) moveTextWhileLayingOut(cell, own[column]!);
		}
		// The column widths may differ, which moves every cell and changes every border, and the style every bar.
		for (const child of this[layoutSymbol].children) {
			const rules = child instanceof AnsiRule ? [child] : child[layoutSymbol].children;
			for (const rule of rules) {
				if (rule instanceof AnsiRule) rule.redraw();
			}
		}
		this[layoutSymbol].firstDirtyChild = 0;
		invalidateLayout(this);
		return true;
	}

	private border(left: string, middle: string, right: string): AnsiRule {
		return new AnsiRule((width) => {
			const cells = (this.columnWidths(width) ?? []).map((cellWidth) => "─".repeat(cellWidth));
			return this.lineStyle(`${left}─${cells.join(`─${middle}─`)}─${right}`);
		});
	}

	private bar(text: string): AnsiRule {
		const rule = new AnsiRule(() => this.lineStyle(text));
		rule.style.width = visibleWidth(text);
		rule.style.flexShrink = 0;
		return rule;
	}

	/** Adds a row of the cells above the bottom border, with the border that separates it from the row above. */
	private addRow(cells: readonly TextBlock[]): void {
		const index = this.cells.length;
		this.cells.push(cells);
		const row = new Box();
		row.style.flexDirection = "row";
		for (const [column, cell] of cells.entries()) row.append(this.bar(column === 0 ? "│ " : " │ "), cell);
		row.append(this.bar(" │"));
		// A separator always follows the header, even when the table has no rows under it.
		const added =
			index === 0 ? [row, this.border("├", "┼", "┤")] : index === 1 ? [row] : [this.border("├", "┼", "┤"), row];
		const bottom = this[layoutSymbol].children.length - 1;
		for (const [offset, element] of added.entries()) insertChild(this, element, bottom + offset);
	}

	/** Removes the last row, which is not the header, with the border above it unless that is the header's. */
	private removeLastRow(): void {
		const children = this[layoutSymbol].children;
		const bottom = children.length - 1;
		const removed = children.slice(this.cells.length === 2 ? bottom - 1 : bottom - 2, bottom);
		for (const element of removed) detach(element);
		this.cells.pop();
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
