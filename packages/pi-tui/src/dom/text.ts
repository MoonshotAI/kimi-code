import type { TextAttributes } from "../colors.ts";
import { getCapabilities, MAX_HYPERLINK_URL_LENGTH } from "../terminal-image.ts";
import { graphemesOf, graphemeWidth, normalizeTerminalOutput, THAI_LAO_AM_REGEX } from "../utils.ts";
import type { ParsedLine } from "./ansi-line.ts";
import {
	backgroundOver,
	CellAttr,
	CONTINUATION,
	cellColor,
	mixTableGeneration,
	refersToMix,
	SPACE,
	TRANSPARENT,
} from "./cell-buffer.ts";
import {
	type BoxStyle,
	boxAround,
	type CanvasHooks,
	type CharStyle,
	type Cursor,
	dropLostFocus,
	Element,
	hooksSymbol,
	hostOf,
	invalidateLayout,
	layoutSymbol,
	NO_CHILDREN,
	type PaintContext,
	type Rect,
	rootOf,
	type SpanStyle,
	selectableWithin,
	styleChangedSymbol,
	takesPointer,
	takesPointerBy,
	type TextBlockStyle,
} from "./element.ts";
import { TextLayout } from "./text-layout.ts";

type InlineNode = Span | string;

interface RunStyle {
	readonly fg: number;
	readonly bg: number;
	readonly attrs: number;
	readonly link: string;
	readonly href: string;
	readonly userSelect: BoxStyle["userSelect"];
	readonly cursor: Cursor | undefined;
	readonly pointerEvents: BoxStyle["pointerEvents"];
}

// A class rather than an object literal: V8 shares hidden classes between literals that have as many properties and
// begin with the same ones, and graphemeCells in tui-dom-screen.ts, whose `{ start, end }` can hold a double in
// `start`, deprecated the hidden class of `{ start, style }` runs, which kept paintText from staying optimized.
class StyleRun {
	readonly start: number;
	readonly style: RunStyle;

	constructor(start: number, style: RunStyle) {
		this.start = start;
		this.style = style;
	}
}

interface SpanContent {
	nodes: InlineNode[];
	href: string | undefined;
	renderedStart: number;
	renderedEnd: number;
}

const contentSymbol = Symbol("pi-tui.dom.content");

const NO_RUNS: readonly StyleRun[] = Object.freeze([]);

class FrameId {}

const NO_FRAME = new FrameId();

class BlockContent implements CanvasHooks {
	readonly block: TextBlock;
	nodes: InlineNode[] = [];
	stale = true;
	/** Counts the changes to the text and its styles; releasing the layout is not a change. */
	changes = 0;
	renderedText = "";
	runs: readonly StyleRun[] = NO_RUNS;
	fill = 0;
	hasThaiLaoAm = false;
	mixGeneration: number | undefined = undefined;
	layout: TextLayout | undefined = undefined;
	laidOutIn = NO_FRAME;
	previouslyLaidOutIn = NO_FRAME;
	paintedIn = NO_FRAME;

	constructor(block: TextBlock) {
		this.block = block;
	}

	measureWidth(width: number): number {
		// The widest logical line is the same at every width, so the text is not wrapped again at this one.
		const layout = layOut(this, this.layout?.width ?? width);
		const clamp = lineClampOf(this.block);
		if (clamp === undefined) return layout.maxHardLineWidth;
		const { widest, last, more } = layout.firstHardLines(clamp);
		return more ? Math.max(widest, last + 1) : widest;
	}

	measureHeight(width: number): number {
		return shownRows(this.block, layOut(this, width));
	}

	paint(context: PaintContext): void {
		paintText(this, layOut(this, context.width), context);
		scope?.painted(this);
	}
}

const UNSTYLED: RunStyle = {
	fg: 0,
	bg: 0,
	attrs: 0,
	link: "",
	href: "",
	userSelect: undefined,
	cursor: undefined,
	pointerEvents: undefined,
};

export const TEXT_ATTRIBUTES: readonly (readonly [keyof TextAttributes, number])[] = [
	["bold", CellAttr.Bold],
	["dim", CellAttr.Dim],
	["italic", CellAttr.Italic],
	["underline", CellAttr.Underline],
	["inverse", CellAttr.Inverse],
	["strikethrough", CellAttr.Strikethrough],
];

const TAB = 0x09;
export const TAB_WIDTH = 3;

function resolveStyle(
	outer: RunStyle,
	style: CharStyle & Pick<BoxStyle, "userSelect" | "cursor" | "pointerEvents">,
	href: string | undefined,
): RunStyle {
	let attrs = outer.attrs;
	for (const [key, attr] of TEXT_ATTRIBUTES) {
		const value = style[key];
		if (value !== undefined) attrs = value ? attrs | attr : attrs & ~attr;
	}
	const fg = style.color === undefined ? outer.fg : cellColor(style.color);
	const bg =
		style.backgroundColor === undefined ? outer.bg : backgroundOver(cellColor(style.backgroundColor), outer.bg);
	const link = href ? linkOpening(href) : outer.link;
	const url = href || outer.href;
	const userSelect = style.userSelect ?? outer.userSelect;
	const cursor = href ? (style.cursor ?? "auto") : (style.cursor ?? outer.cursor);
	const pointerEvents = style.pointerEvents ?? outer.pointerEvents;
	if (
		fg === outer.fg &&
		bg === outer.bg &&
		attrs === outer.attrs &&
		link === outer.link &&
		url === outer.href &&
		userSelect === outer.userSelect &&
		cursor === outer.cursor &&
		pointerEvents === outer.pointerEvents
	) {
		return outer;
	}
	return { fg, bg, attrs, link, href: url, userSelect, cursor, pointerEvents };
}

function linkOpening(url: string): string {
	return getCapabilities().hyperlinks && url.length <= MAX_HYPERLINK_URL_LENGTH ? `\x1b]8;;${url}\x1b\\` : "";
}

function flatten(content: BlockContent): void {
	const base = resolveStyle(UNSTYLED, content.block[layoutSymbol].style, undefined);
	const runs: StyleRun[] = [];
	let text = "";
	const add = (nodes: readonly InlineNode[], style: RunStyle): void => {
		for (const node of nodes) {
			if (typeof node === "string") {
				if (runs.at(-1)?.style !== style) runs.push(new StyleRun(text.length, style));
				text += node;
				continue;
			}
			const span = node[contentSymbol];
			span.renderedStart = text.length;
			if (!node.hidden) add(span.nodes, resolveStyle(style, node[layoutSymbol].style, span.href));
			span.renderedEnd = text.length;
		}
	};
	add(content.nodes, base);
	content.renderedText = text;
	content.runs = runs;
	content.fill = base.bg;
	content.mixGeneration =
		refersToMix(base.bg) || runs.some(({ style }) => refersToMix(style.fg) || refersToMix(style.bg))
			? mixTableGeneration()
			: undefined;
	content.hasThaiLaoAm = THAI_LAO_AM_REGEX.test(text);
	content.stale = false;
}

interface TextScope {
	laidOut(content: BlockContent, built: boolean): void;
	painted(content: BlockContent): void;
}

/**
 * Releases at the end of each frame of a document the text layouts that frame no longer needs: the first layout of a
 * long document, and each one at a new width, measures every text block, while a frame shows only a few. A block
 * keeps its layout when the frame painted it, since the next frame most likely paints it again, or when this frame and
 * the one before both laid it out. The second rule is for a block that changes on every frame while off screen, as a
 * reply that is still streaming does while the reader is scrolled up: keeping its layout lets each appended piece
 * update the layout instead of laying out the whole text again. Every other block the frame laid out is released, and
 * so is a block the frame before kept that this frame did not lay out: it no longer shows and no longer changes.
 */
export class TextSweep implements TextScope {
	private frame = new FrameId();
	private previousFrame = new FrameId();
	private laidOutBlocks: BlockContent[] = [];
	private kept: BlockContent[] = [];

	laidOut(content: BlockContent): void {
		if (content.laidOutIn === this.frame) return;
		content.previouslyLaidOutIn = content.laidOutIn;
		content.laidOutIn = this.frame;
		this.laidOutBlocks.push(content);
	}

	painted(content: BlockContent): void {
		content.paintedIn = this.frame;
	}

	endFrame(): void {
		const { frame, previousFrame } = this;
		for (const content of this.kept) {
			if (content.laidOutIn !== frame) release(content);
		}
		const kept: BlockContent[] = [];
		for (const content of this.laidOutBlocks) {
			if (content.paintedIn === frame || content.previouslyLaidOutIn === previousFrame) kept.push(content);
			else release(content);
		}
		this.kept = kept;
		this.laidOutBlocks = [];
		this.previousFrame = frame;
		this.frame = new FrameId();
	}
}

/**
 * Releases the layouts that a render to lines or a read of a span's bounds built once it returns, since a frame of a
 * document might never lay those blocks out again to release them. Layouts built before it stay.
 */
class TemporaryText implements TextScope {
	private readonly built: BlockContent[] = [];

	laidOut(content: BlockContent, built: boolean): void {
		if (built) this.built.push(content);
	}

	painted(): void {}

	release(): void {
		for (const content of this.built) release(content);
	}
}

export const textSweepSymbol = Symbol("pi-tui.dom.textSweep");

/**
 * Code that reads text layouts runs in inDocumentFrame or withTemporaryText: a layout built with no scope stays until
 * a frame lays its block out, which an off-screen block that does not change might never get.
 */
let scope: TextScope | undefined;

export function inDocumentFrame<T>(sweep: TextSweep, use: () => T): T {
	const outer = scope;
	scope = sweep;
	try {
		return use();
	} finally {
		scope = outer;
	}
}

export function withTemporaryText<T>(use: () => T): T {
	if (scope instanceof TemporaryText) return use();
	const outer = scope;
	const temporary = new TemporaryText();
	scope = temporary;
	try {
		return use();
	} finally {
		scope = outer;
		temporary.release();
	}
}

/** The width a nowrap block lays its text out at: wide enough that no line wraps, and still a small integer. */
const NO_WRAP = 0x3fffffff;

function layOut(content: BlockContent, width: number): TextLayout {
	const built = content.layout === undefined;
	if (content.stale || (content.mixGeneration !== undefined && content.mixGeneration !== mixTableGeneration())) {
		flatten(content);
	}
	const wrapWidth = content.block[layoutSymbol].style.textWrap === "nowrap" ? NO_WRAP : width;
	if (content.layout) content.layout.update(content.renderedText, wrapWidth);
	else content.layout = new TextLayout(content.renderedText, wrapWidth);
	scope?.laidOut(content, built);
	return content.layout;
}

function release(content: BlockContent): void {
	content.layout = undefined;
	content.renderedText = "";
	content.runs = NO_RUNS;
	content.stale = true;
}

function runIndexAt(runs: readonly StyleRun[], offset: number): number {
	let low = 0;
	let high = runs.length - 1;
	while (low < high) {
		const middle = (low + high + 1) >>> 1;
		if (runs[middle]!.start <= offset) low = middle;
		else high = middle - 1;
	}
	return low;
}

export function blockAround(node: TextBlock | Span): TextBlock | undefined {
	let element: Element | null = node;
	while (element instanceof Span) element = element.parent;
	return element instanceof TextBlock ? element : undefined;
}

function changed(content: BlockContent): void {
	content.stale = true;
	content.changes++;
}

/**
 * Counts the changes to the block's text and styles, so that code that keeps what it read from the text can tell
 * whether it is still current without laying the text out again.
 */
export function textChangesOf(block: TextBlock): number {
	return block[contentSymbol].changes;
}

function relayoutText(node: TextBlock | Span): void {
	const block = blockAround(node);
	if (!block) return;
	changed(block[contentSymbol]);
	invalidateLayout(block)?.requestRender();
}

function repaintText(node: Span): void {
	const block = blockAround(node);
	if (!block) return;
	changed(block[contentSymbol]);
	hostOf(block)?.requestRender();
}

function textOf(nodes: readonly InlineNode[]): string {
	let text = "";
	for (const node of nodes) text += typeof node === "string" ? node : textOf(node[contentSymbol].nodes);
	return text;
}

function childrenOf(container: TextBlock | Span): readonly Span[] {
	const node = container[layoutSymbol];
	if (node.children === NO_CHILDREN) {
		node.children = container[contentSymbol].nodes.filter((child): child is Span => typeof child !== "string");
	}
	return node.children as readonly Span[];
}

function childrenIfRead(container: TextBlock | Span): Span[] | undefined {
	const { children } = container[layoutSymbol];
	return children === NO_CHILDREN ? undefined : (children as Span[]);
}

function assertCanContain(container: TextBlock | Span, nodes: readonly InlineNode[]): void {
	for (const node of nodes) {
		if (typeof node === "string") continue;
		for (let ancestor: Element | null = container; ancestor; ancestor = ancestor.parent) {
			if (ancestor === node) throw new Error("An element cannot be inserted into itself or its descendants");
		}
	}
}

function appendNodes(container: TextBlock | Span, nodes: readonly InlineNode[]): void {
	const content = container[contentSymbol];
	const list = content.nodes;
	const wasEmpty = list.length === 0;
	for (const node of nodes) {
		if (typeof node !== "string") {
			removeSpan(node);
			node[layoutSymbol].parent = container;
			list.push(node);
			childrenIfRead(container)?.push(node);
		} else if (node !== "") {
			const last = list.at(-1);
			if (typeof last === "string") list[list.length - 1] = last + node;
			else list.push(node);
		}
	}
	// Pushing leaves room for more children, which most blocks and spans never get: keep a copy without it.
	if (wasEmpty && list.length > 0) content.nodes = list.slice();
}

function removeSpan(span: Span): void {
	const parent = span.parent;
	if (!(parent instanceof TextBlock || parent instanceof Span)) return;
	const list = parent[contentSymbol].nodes;
	list.splice(list.indexOf(span), 1);
	const children = childrenIfRead(parent);
	children?.splice(children.indexOf(span), 1);
	span[layoutSymbol].parent = null;
	relayoutText(parent);
}

function clearNodes(container: TextBlock | Span): void {
	const list = container[contentSymbol].nodes;
	for (const node of list) {
		if (typeof node !== "string") node[layoutSymbol].parent = null;
	}
	list.length = 0;
	const children = childrenIfRead(container);
	if (children) children.length = 0;
}

function append(container: TextBlock | Span, nodes: readonly InlineNode[]): void {
	assertCanContain(container, nodes);
	appendNodes(container, nodes);
	relayoutText(container);
}

function replaceChildren(container: TextBlock | Span, nodes: readonly InlineNode[]): void {
	assertCanContain(container, nodes);
	clearNodes(container);
	appendNodes(container, nodes);
	relayoutText(container);
}

/**
 * Replaces the children, without asking the document for a frame: for a caller that builds its text while the frame
 * that shows it is being laid out, which is too late to ask for that frame and too early to need another.
 */
export function replaceTextWhileLayingOut(container: TextBlock | Span, nodes: readonly InlineNode[]): void {
	assertCanContain(container, nodes);
	clearNodes(container);
	appendNodes(container, nodes);
	const block = blockAround(container);
	if (!block) return;
	changed(block[contentSymbol]);
	invalidateLayout(block);
}

/** Moves the children of `from` into `to`, in place of its own, as replaceTextWhileLayingOut() replaces them. */
export function moveTextWhileLayingOut(from: TextBlock, to: TextBlock): void {
	replaceTextWhileLayingOut(to, [...from[contentSymbol].nodes]);
}

function setTextContent(container: TextBlock | Span, text: string): void {
	const list = container[contentSymbol].nodes;
	if (text === "" ? list.length === 0 : list.length === 1 && list[0] === text) return;
	clearNodes(container);
	appendNodes(container, [text]);
	relayoutText(container);
}

class RowCells implements ParsedLine {
	width = 0;
	readonly chars: string[] = [];
	fg = new Uint32Array(0);
	bg = new Uint32Array(0);
	attrs = new Uint8Array(0);
	readonly links: string[] = [];
	readonly hrefs: string[] = [];
	readonly cursorColumn = null;

	reserve(width: number): void {
		if (width <= this.fg.length) return;
		const size = Math.max(width, this.fg.length * 2);
		this.fg = new Uint32Array(size);
		this.bg = new Uint32Array(size);
		this.attrs = new Uint8Array(size);
	}

	set(x: number, char: string, fg: number, bg: number, attrs: number, link: string, href: string): void {
		this.chars[x] = char;
		this.fg[x] = fg;
		this.bg[x] = bg === 0 ? TRANSPARENT : bg;
		this.attrs[x] = attrs;
		this.links[x] = link;
		this.hrefs[x] = href;
	}

	setGrapheme(x: number, grapheme: string, width: number, style: RunStyle): void {
		const { fg, bg, attrs, link, href } = style;
		this.set(x, grapheme, fg, bg, attrs, link, href);
		for (let cell = 1; cell < width; cell++) this.set(x + cell, CONTINUATION, fg, bg, attrs, link, href);
	}
}

const row = new RowCells();
const unitStrings: string[] = [];

function lineClampOf(block: TextBlock): number | undefined {
	const clamp = block[layoutSymbol].style.lineClamp;
	return clamp === undefined || clamp < 1 ? undefined : Math.floor(clamp);
}

function shownRows(block: TextBlock, layout: TextLayout): number {
	const rows = layout.text === "" ? 0 : layout.lines.length;
	const clamp = lineClampOf(block);
	return clamp === undefined ? rows : Math.min(rows, clamp);
}

/** The ellipsis that ends a row where the row cuts its text. */
export interface RowEllipsis {
	/** The column it takes, right after the graphemes the row still shows. */
	readonly column: number;
	/** The offset of the first grapheme it hides, or the end of its row where it only hides the rows after it. */
	readonly cut: number;
	/** The end of the text it stands for: the end of its row, or of the whole text where it ends a lineClamp. */
	readonly end: number;
	/**
	 * The offset of the text it belongs to, which gives it its style and the pointer events over it. As in Chrome, that
	 * is the last thing its row shows: the line break that ends the row where the row keeps all its text, otherwise the
	 * last grapheme the row shows, or the first one it hides where it shows none.
	 */
	readonly owner: number;
}

/**
 * The ellipsis of a row: a row cut at the right edge with textOverflow "ellipsis" has one, and so does the last row a
 * lineClamp shows when more text follows. It takes the column after the graphemes that fit in front of it, and the
 * rest of the row does not show.
 */
export function rowEllipsis(
	block: TextBlock,
	layout: TextLayout,
	line: number,
	width: number,
): RowEllipsis | undefined {
	const row = layout.lines[line]!;
	const shown = shownRows(block, layout);
	const endsClamp = line === shown - 1 && shown < layout.lines.length;
	if (!endsClamp && !(block[layoutSymbol].style.textOverflow === "ellipsis" && row.width > width)) return undefined;
	const room = Math.min(row.width, width - 1);
	let column = 0;
	let last: number | undefined;
	let index = layout.graphemeIndexAt(row.start);
	for (; layout.graphemeStart(index) < row.end; index++) {
		const cells = layout.graphemeWidth(index);
		if (cells === 0) continue;
		if (column + cells > room) break;
		last = layout.graphemeStart(index);
		column += cells;
	}
	const cut = Math.min(layout.graphemeStart(index), row.end);
	const owner = cut === row.end && row.hardBreak ? row.end : (last ?? cut);
	return { column, cut, end: endsClamp ? layout.text.length : row.end, owner };
}

function paintText(content: BlockContent, layout: TextLayout, context: PaintContext): void {
	const { renderedText: text, runs, fill, block } = content;
	const lines = text === "" ? [] : layout.lines;
	const shown = shownRows(block, layout);
	const { visible } = context;
	const end = visible.y + visible.height;
	for (let y = visible.y; y < (fill === 0 ? Math.min(end, shown) : end); y++) {
		const line = y < shown ? lines[y] : undefined;
		row.reserve(Math.max(line?.width ?? 0, context.width));
		let x = 0;
		if (line) {
			const ellipsis = rowEllipsis(block, layout, y, context.width);
			const shownEnd = ellipsis?.cut ?? line.end;
			let runIndex = runIndexAt(runs, line.start);
			let style = runs[runIndex]!.style;
			let nextRun = runs[runIndex + 1]?.start ?? text.length;
			for (let index = layout.graphemeIndexAt(line.start); layout.graphemeStart(index) < shownEnd; index++) {
				const width = layout.graphemeWidth(index);
				if (width === 0) continue;
				const start = layout.graphemeStart(index);
				while (start >= nextRun) {
					style = runs[++runIndex]!.style;
					nextRun = runs[runIndex + 1]?.start ?? text.length;
				}
				const length = layout.graphemeEnd(index) - start;
				const code = text.charCodeAt(start);
				if (length === 1 && code === TAB) {
					for (let cell = 0; cell < TAB_WIDTH; cell++) row.setGrapheme(x + cell, SPACE, 1, style);
				} else {
					const grapheme = length === 1 ? (unitStrings[code] ??= text[start]!) : text.slice(start, start + length);
					if (content.hasThaiLaoAm && THAI_LAO_AM_REGEX.test(grapheme)) paintDecomposed(grapheme, x, style);
					else row.setGrapheme(x, grapheme, width, style);
				}
				x += width;
			}
			if (ellipsis) {
				if (ellipsis.column < context.width) {
					row.setGrapheme(x, "…", 1, runs[runIndexAt(runs, ellipsis.owner)]!.style);
				}
				x += 1;
			}
		}
		row.width = fill === 0 ? x : Math.max(x, context.width);
		for (let cell = x; cell < row.width; cell++) row.set(cell, SPACE, 0, fill, 0, "", "");
		context.writeLine(row, 0, y);
	}
}

function paintDecomposed(grapheme: string, x: number, style: RunStyle): void {
	for (const part of graphemesOf(normalizeTerminalOutput(grapheme))) {
		const width = graphemeWidth(part);
		if (width === 0) continue;
		row.setGrapheme(x, part, width, style);
		x += width;
	}
}

/**
 * One rect for each of the first `rows` rows the text between two rendered offsets takes, from the text's top left
 * corner.
 */
function textRects(layout: TextLayout, start: number, end: number, rows: number): Rect[] {
	const { lines } = layout;
	const rects: Rect[] = [];
	for (let line = layout.lineIndexAt(start); line < rows && lines[line]!.start < end; line++) {
		const { start: lineStart, end: lineEnd } = lines[line]!;
		let left = -1;
		let right = 0;
		let x = 0;
		for (let index = layout.graphemeIndexAt(lineStart); layout.graphemeStart(index) < lineEnd; index++) {
			const offset = layout.graphemeStart(index);
			const width = layout.graphemeWidth(index);
			if (offset >= start && offset < end && width > 0) {
				if (left < 0) left = x;
				right = x + width;
			}
			x += width;
		}
		if (left >= 0) rects.push({ x: left, y: line, width: right - left, height: 1 });
	}
	return rects;
}

/**
 * The offset of the text a block shows at a cell: the grapheme painted there, or the text the ellipsis there belongs
 * to. Undefined for a cell that shows no text: past its row, in a row a lineClamp hides, or under a grapheme the right
 * edge cuts.
 */
function offsetPaintedAt(
	block: TextBlock,
	layout: TextLayout,
	width: number,
	column: number,
	line: number,
): number | undefined {
	if (line < 0 || line >= shownRows(block, layout) || column < 0 || column >= width) return undefined;
	const ellipsis = rowEllipsis(block, layout, line, width);
	if (ellipsis && column >= ellipsis.column) return column === ellipsis.column ? ellipsis.owner : undefined;
	const row = layout.lines[line]!;
	let x = 0;
	for (let index = layout.graphemeIndexAt(row.start); layout.graphemeStart(index) < row.end; index++) {
		const cells = layout.graphemeWidth(index);
		if (cells === 0) continue;
		if (x + cells > width) return undefined;
		if (column < x + cells) return layout.graphemeStart(index);
		x += cells;
	}
	return undefined;
}

function spanTakingPointerAt(
	container: TextBlock | Span,
	offset: number,
	containerTakesPointer: boolean,
): Span | undefined {
	for (const span of childrenOf(container)) {
		const { renderedStart, renderedEnd } = span[contentSymbol];
		if (offset < renderedStart || offset >= renderedEnd) continue;
		const spanTakesPointer = takesPointerBy(span[layoutSymbol].style.pointerEvents, containerTakesPointer);
		return spanTakingPointerAt(span, offset, spanTakesPointer) ?? (spanTakesPointer ? span : undefined);
	}
	return undefined;
}

export function spanAt(block: TextBlock, column: number, lineIndex: number): Span | undefined {
	if (childrenOf(block).length === 0) return undefined;
	const content = block[contentSymbol];
	const width = Math.max(1, block[layoutSymbol].rect.width);
	const offset = withTemporaryText(() => offsetPaintedAt(block, layOut(content, width), width, column, lineIndex));
	return offset === undefined ? undefined : spanTakingPointerAt(block, offset, takesPointer(block));
}

export interface SelectableText {
	readonly block: TextBlock;
	readonly layout: TextLayout;
	readonly width: number;
	readonly ranges: readonly number[];
	/** The rows the block shows: those of its layout, or as many as its lineClamp. */
	readonly rows: number;
}

export function selectableText(block: TextBlock, selectable: boolean): SelectableText {
	const width = Math.max(1, block[layoutSymbol].rect.width);
	const layout = layOut(block[contentSymbol], width);
	const { runs, renderedText } = block[contentSymbol];
	const ranges: number[] = [];
	for (let index = 0; index < runs.length; index++) {
		const { start, style } = runs[index]!;
		if (!(style.userSelect === undefined ? selectable : style.userSelect !== "none")) continue;
		const end = runs[index + 1]?.start ?? renderedText.length;
		if (ranges.at(-1) === start) ranges[ranges.length - 1] = end;
		else ranges.push(start, end);
	}
	return { block, layout, width, ranges, rows: shownRows(block, layout) };
}

export function isTextSelectable(block: TextBlock, renderedOffset: number): boolean {
	const content = block[contentSymbol];
	if (content.stale) flatten(content);
	const own = content.runs[runIndexAt(content.runs, renderedOffset)]?.style.userSelect;
	return own !== undefined ? own !== "none" : selectableWithin(block.parent);
}

export interface TextHit {
	readonly onText: boolean;
	readonly cursor: Cursor | undefined;
	readonly hasLink: boolean;
	readonly selectable: boolean;
}

const OFF_TEXT: TextHit = { onText: false, cursor: undefined, hasLink: false, selectable: false };

export function textCursorAt(block: TextBlock, localX: number, localY: number): TextHit {
	const { width } = block.getBoundingClientRect();
	if (width <= 0) return OFF_TEXT;
	return withTemporaryText(() => {
		const content = block[contentSymbol];
		const offset = offsetPaintedAt(block, layOut(content, width), width, localX, localY);
		return offset === undefined ? OFF_TEXT : hitAt(content, offset, block);
	});
}

function hitAt(content: BlockContent, offset: number, block: TextBlock): TextHit {
	const run = content.runs[runIndexAt(content.runs, offset)]?.style;
	if (!run || run.pointerEvents === "none") return OFF_TEXT;
	const selectable = run.userSelect !== undefined ? run.userSelect !== "none" : selectableWithin(block.parent);
	return { onText: true, cursor: run.cursor, hasLink: run.href !== "", selectable };
}

/**
 * A block of text, as a block element with white-space: pre-wrap shows it: line breaks are kept and rows wrap at
 * the width of the block. Its children are spans and strings.
 */
export class TextBlock extends Element {
	declare readonly style: TextBlockStyle;
	/** @internal */
	readonly [contentSymbol]: BlockContent = new BlockContent(this);
	/** @internal */
	override readonly [hooksSymbol]: CanvasHooks = this[contentSymbol];

	constructor(text = "") {
		super();
		appendNodes(this, [text]);
	}

	/** The spans among the children, in one array that changes as they do; strings are text, which is not an element. */
	override get children(): readonly Span[] {
		return childrenOf(this);
	}

	/** The text of every string inside, hidden spans included; setting it replaces the children with the text. */
	get textContent(): string {
		return textOf(this[contentSymbol].nodes);
	}

	set textContent(text: string) {
		setTextContent(this, text);
	}

	append(...nodes: (Span | string)[]): void {
		append(this, nodes);
	}

	replaceChildren(...nodes: (Span | string)[]): void {
		replaceChildren(this, nodes);
	}

	/** @internal */
	override [styleChangedSymbol](key: PropertyKey): void {
		changed(this[contentSymbol]);
		super[styleChangedSymbol](key);
	}
}

/**
 * A stretch of text inside a TextBlock. With an href it is a link, as <a href> is. Pointer events over its text go to
 * it, as to an inline element in a browser, unless it is set to pointerEvents "none".
 */
export class Span extends Element {
	declare readonly style: SpanStyle;
	/** @internal */
	readonly [contentSymbol]: SpanContent = { nodes: [], href: undefined, renderedStart: 0, renderedEnd: 0 };

	constructor(text = "") {
		super();
		this[layoutSymbol].inline = true;
		appendNodes(this, [text]);
	}

	get href(): string | undefined {
		return this[contentSymbol].href;
	}

	set href(href: string | undefined) {
		const content = this[contentSymbol];
		if (href === content.href) return;
		content.href = href;
		repaintText(this);
	}

	override get hidden(): boolean {
		return super.hidden;
	}

	override set hidden(hidden: boolean) {
		if (hidden === this[layoutSymbol].hidden) return;
		this[layoutSymbol].hidden = hidden;
		relayoutText(this);
		if (hidden) dropLostFocus(rootOf(this));
	}

	/** The spans among the children, in one array that changes as they do; strings are text, which is not an element. */
	override get children(): readonly Span[] {
		return childrenOf(this);
	}

	/** The text of every string inside, hidden spans included; setting it replaces the children with the text. */
	get textContent(): string {
		return textOf(this[contentSymbol].nodes);
	}

	set textContent(text: string) {
		setTextContent(this, text);
	}

	append(...nodes: (Span | string)[]): void {
		append(this, nodes);
	}

	replaceChildren(...nodes: (Span | string)[]): void {
		replaceChildren(this, nodes);
	}

	override remove(): void {
		removeSpan(this);
	}

	/** @internal */
	override [styleChangedSymbol](): void {
		repaintText(this);
	}

	/** One rect for each row the span's text takes, as a browser gives an inline element that wraps. */
	override getClientRects(): readonly Rect[] {
		let block: Element | null = this;
		for (; block instanceof Span; block = block.parent) {
			if (block.hidden) return [];
		}
		if (!(block instanceof TextBlock)) return [];
		const { x, y, width } = block.getBoundingClientRect();
		if (width === 0) return [];
		const content = block[contentSymbol];
		const rects = withTemporaryText(() => {
			const layout = layOut(content, width);
			const { renderedStart, renderedEnd } = this[contentSymbol];
			return textRects(layout, renderedStart, renderedEnd, shownRows(block, layout));
		});
		return rects.map((rect) => ({ ...rect, x: x + rect.x, y: y + rect.y }));
	}

	/** The smallest box around getClientRects(); all zeros when there are none. */
	override getBoundingClientRect(): Rect {
		return boxAround(this.getClientRects()) ?? { x: 0, y: 0, width: 0, height: 0 };
	}
}
