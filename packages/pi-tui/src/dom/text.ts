import type { TextAttributes } from "../colors.ts";
import { getCapabilities, MAX_HYPERLINK_URL_LENGTH } from "../terminal-image.ts";
import { graphemesOf, graphemeWidth, normalizeTerminalOutput, THAI_LAO_AM_REGEX } from "../utils.ts";
import type { ParsedLine } from "./ansi-line.ts";
import { backgroundOver, CellAttr, CONTINUATION, cellColor, SPACE } from "./cell-buffer.ts";
import {
	type BoxStyle,
	type CanvasHooks,
	type CharStyle,
	Element,
	hooksSymbol,
	hostOf,
	invalidateLayout,
	layoutSymbol,
	leaveTopLayerIfRemoved,
	NO_CHILDREN,
	type PaintContext,
	type Rect,
	rootOf,
	type SpanStyle,
	styleChangedSymbol,
	type TextBlockStyle,
} from "./element.ts";
import { TextLayout } from "./text-layout.ts";

type InlineNode = Span | string;

interface RunStyle {
	readonly fg: number;
	readonly bg: number;
	readonly attrs: number;
	readonly link: string;
	readonly userSelect: BoxStyle["userSelect"];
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
	layout: TextLayout | undefined = undefined;
	laidOutIn = NO_FRAME;
	previouslyLaidOutIn = NO_FRAME;
	paintedIn = NO_FRAME;

	constructor(block: TextBlock) {
		this.block = block;
	}

	measureWidth(width: number): number {
		// The widest logical line is the same at every width, so the text is not wrapped again at this one.
		return layOut(this, this.layout?.width ?? width).maxHardLineWidth;
	}

	measureHeight(width: number): number {
		const layout = layOut(this, width);
		return layout.text === "" ? 0 : layout.lines.length;
	}

	paint(context: PaintContext): void {
		paintText(this, layOut(this, context.width), context);
		scope?.painted(this);
	}
}

const UNSTYLED: RunStyle = { fg: 0, bg: 0, attrs: 0, link: "", userSelect: undefined };

export const TEXT_ATTRIBUTES: readonly (readonly [keyof TextAttributes, number])[] = [
	["bold", CellAttr.Bold],
	["dim", CellAttr.Dim],
	["italic", CellAttr.Italic],
	["underline", CellAttr.Underline],
	["inverse", CellAttr.Inverse],
	["strikethrough", CellAttr.Strikethrough],
];

const TAB = 0x09;
const TAB_WIDTH = 3;

function resolveStyle(
	outer: RunStyle,
	style: CharStyle & Pick<BoxStyle, "userSelect">,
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
	const userSelect = style.userSelect ?? outer.userSelect;
	if (
		fg === outer.fg &&
		bg === outer.bg &&
		attrs === outer.attrs &&
		link === outer.link &&
		userSelect === outer.userSelect
	) {
		return outer;
	}
	return { fg, bg, attrs, link, userSelect };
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
	if (content.stale) flatten(content);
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

function blockAround(node: TextBlock | Span): TextBlock | undefined {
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

function appendNodes(container: TextBlock | Span, nodes: readonly InlineNode[]): Set<Element> | undefined {
	const content = container[contentSymbol];
	const list = content.nodes;
	const wasEmpty = list.length === 0;
	let oldRoots: Set<Element> | undefined;
	for (const node of nodes) {
		if (typeof node !== "string") {
			if (node.parent) (oldRoots ??= new Set()).add(rootOf(node));
			removeSpan(node, false);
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
	return oldRoots;
}

function removeSpan(span: Span, notifyRemoved = true): void {
	const parent = span.parent;
	if (!(parent instanceof TextBlock || parent instanceof Span)) return;
	const root = rootOf(parent);
	const list = parent[contentSymbol].nodes;
	list.splice(list.indexOf(span), 1);
	const children = childrenIfRead(parent);
	children?.splice(children.indexOf(span), 1);
	span[layoutSymbol].parent = null;
	relayoutText(parent);
	if (notifyRemoved) leaveTopLayerIfRemoved(root);
}

function clearNodes(container: TextBlock | Span): boolean {
	const list = container[contentSymbol].nodes;
	let removedSpan = false;
	for (const node of list) {
		if (typeof node !== "string") {
			node[layoutSymbol].parent = null;
			removedSpan = true;
		}
	}
	list.length = 0;
	const children = childrenIfRead(container);
	if (children) children.length = 0;
	return removedSpan;
}

function append(container: TextBlock | Span, nodes: readonly InlineNode[]): void {
	assertCanContain(container, nodes);
	const oldRoots = appendNodes(container, nodes);
	relayoutText(container);
	if (oldRoots) for (const oldRoot of oldRoots) leaveTopLayerIfRemoved(oldRoot);
}

function replaceChildren(container: TextBlock | Span, nodes: readonly InlineNode[]): void {
	assertCanContain(container, nodes);
	const root = rootOf(container);
	const removedSpan = clearNodes(container);
	const oldRoots = appendNodes(container, nodes);
	relayoutText(container);
	if (oldRoots) for (const oldRoot of oldRoots) if (oldRoot !== root) leaveTopLayerIfRemoved(oldRoot);
	if (removedSpan || oldRoots?.has(root)) leaveTopLayerIfRemoved(root);
}

/**
 * Replaces the children, without asking the document for a frame: for a caller that builds its text while the frame
 * that shows it is being laid out, which is too late to ask for that frame and too early to need another.
 */
export function replaceTextWhileLayingOut(container: TextBlock | Span, nodes: readonly InlineNode[]): void {
	assertCanContain(container, nodes);
	const root = rootOf(container);
	const removedSpan = clearNodes(container);
	const oldRoots = appendNodes(container, nodes);
	const block = blockAround(container);
	if (block) {
		changed(block[contentSymbol]);
		invalidateLayout(block);
	}
	if (oldRoots) for (const oldRoot of oldRoots) if (oldRoot !== root) leaveTopLayerIfRemoved(oldRoot);
	if (removedSpan || oldRoots?.has(root)) leaveTopLayerIfRemoved(root);
}

/** Moves the children of `from` into `to`, in place of its own, as replaceTextWhileLayingOut() replaces them. */
export function moveTextWhileLayingOut(from: TextBlock, to: TextBlock): void {
	replaceTextWhileLayingOut(to, [...from[contentSymbol].nodes]);
}

function setTextContent(container: TextBlock | Span, text: string): void {
	const list = container[contentSymbol].nodes;
	if (text === "" ? list.length === 0 : list.length === 1 && list[0] === text) return;
	const root = rootOf(container);
	const removedSpan = clearNodes(container);
	appendNodes(container, [text]);
	relayoutText(container);
	if (removedSpan) leaveTopLayerIfRemoved(root);
}

class RowCells implements ParsedLine {
	width = 0;
	readonly chars: string[] = [];
	fg = new Uint32Array(0);
	bg = new Uint32Array(0);
	attrs = new Uint8Array(0);
	readonly links: string[] = [];
	readonly cursorColumn = null;

	reserve(width: number): void {
		if (width <= this.fg.length) return;
		const size = Math.max(width, this.fg.length * 2);
		this.fg = new Uint32Array(size);
		this.bg = new Uint32Array(size);
		this.attrs = new Uint8Array(size);
	}

	set(x: number, char: string, fg: number, bg: number, attrs: number, link: string): void {
		this.chars[x] = char;
		this.fg[x] = fg;
		this.bg[x] = bg;
		this.attrs[x] = attrs;
		this.links[x] = link;
	}

	setGrapheme(x: number, grapheme: string, width: number, style: RunStyle): void {
		this.set(x, grapheme, style.fg, style.bg, style.attrs, style.link);
		for (let cell = 1; cell < width; cell++) this.set(x + cell, CONTINUATION, style.fg, style.bg, style.attrs, style.link);
	}
}

const row = new RowCells();
const unitStrings: string[] = [];

function paintText(content: BlockContent, layout: TextLayout, context: PaintContext): void {
	const { renderedText: text, runs, fill } = content;
	const lines = text === "" ? [] : layout.lines;
	const { visible } = context;
	const end = visible.y + visible.height;
	const ellipsis = content.block[layoutSymbol].style.textOverflow === "ellipsis";
	for (let y = visible.y; y < (fill === 0 ? Math.min(end, lines.length) : end); y++) {
		const line = lines[y];
		row.reserve(Math.max(line?.width ?? 0, context.width));
		let x = 0;
		if (line) {
			const cut = ellipsis && line.width > context.width ? context.width - 1 : Number.POSITIVE_INFINITY;
			let runIndex = runIndexAt(runs, line.start);
			let style = runs[runIndex]!.style;
			let nextRun = runs[runIndex + 1]?.start ?? text.length;
			for (let index = layout.graphemeIndexAt(line.start); layout.graphemeStart(index) < line.end; index++) {
				const width = layout.graphemeWidth(index);
				if (width === 0) continue;
				const start = layout.graphemeStart(index);
				while (start >= nextRun) {
					style = runs[++runIndex]!.style;
					nextRun = runs[runIndex + 1]?.start ?? text.length;
				}
				if (x + (text.charCodeAt(start) === TAB ? TAB_WIDTH : width) > cut) {
					if (cut >= 0) row.setGrapheme(x, "…", 1, style);
					x += 1;
					break;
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
		}
		row.width = fill === 0 ? x : Math.max(x, context.width);
		for (let cell = x; cell < row.width; cell++) row.set(cell, SPACE, 0, fill, 0, "");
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

function textBounds(layout: TextLayout, start: number, end: number): Rect | undefined {
	const { lines } = layout;
	let left = Number.POSITIVE_INFINITY;
	let right = 0;
	let top = -1;
	let bottom = -1;
	for (let line = layout.lineIndexAt(start); line < lines.length && lines[line]!.start < end; line++) {
		const { start: lineStart, end: lineEnd } = lines[line]!;
		let x = 0;
		for (let index = layout.graphemeIndexAt(lineStart); layout.graphemeStart(index) < lineEnd; index++) {
			const offset = layout.graphemeStart(index);
			const width = layout.graphemeWidth(index);
			if (offset >= start && offset < end && width > 0) {
				left = Math.min(left, x);
				right = Math.max(right, x + width);
				if (top < 0) top = line;
				bottom = line;
			}
			x += width;
		}
	}
	return top < 0 ? undefined : { x: left, y: top, width: right - left, height: bottom - top + 1 };
}

function hasVisibleSpan(nodes: readonly InlineNode[]): boolean {
	for (const node of nodes) {
		if (typeof node !== "string" && !node.hidden) return true;
	}
	return false;
}

function deepestSpanAtOffset(nodes: readonly InlineNode[], offset: number): Span | undefined {
	for (const node of nodes) {
		if (typeof node === "string" || node.hidden) continue;
		const span = node[contentSymbol];
		if (offset >= span.renderedStart && offset < span.renderedEnd) {
			return deepestSpanAtOffset(span.nodes, offset) ?? node;
		}
	}
	return undefined;
}

/**
 * The deepest visible Span painted at screen cell (x, y) inside `block` placed at `blockRect` and clipped to `clip`,
 * ignoring wide graphemes whose half-cut cells `CellBuffer.writeLine` blanks at a clip edge.
 */
export function spanAtCell(block: TextBlock, blockRect: Rect, clip: Rect, x: number, y: number): Span | undefined {
	const content = block[contentSymbol];
	if (blockRect.width <= 0 || blockRect.height <= 0 || clip.width <= 0 || clip.height <= 0) return undefined;
	if (!hasVisibleSpan(content.nodes)) return undefined;
	const clipLeft = Math.max(blockRect.x, clip.x);
	const clipRight = Math.min(blockRect.x + blockRect.width, clip.x + clip.width);
	const clipTop = Math.max(blockRect.y, clip.y);
	const clipBottom = Math.min(blockRect.y + blockRect.height, clip.y + clip.height);
	if (x < clipLeft || x >= clipRight || y < clipTop || y >= clipBottom) return undefined;
	const lineIndex = y - blockRect.y;
	const targetCol = x - blockRect.x;
	return withTemporaryText(() => {
		const layout = layOut(content, blockRect.width);
		if (layout.text === "" || lineIndex >= layout.lines.length) return undefined;
		const line = layout.lines[lineIndex]!;
		const text = content.renderedText;
		const ellipsis = block[layoutSymbol].style.textOverflow === "ellipsis";
		const cut = ellipsis && line.width > blockRect.width ? blockRect.width - 1 : Number.POSITIVE_INFINITY;
		let col = 0;
		for (let index = layout.graphemeIndexAt(line.start); layout.graphemeStart(index) < line.end; index++) {
			const width = layout.graphemeWidth(index);
			if (width === 0) continue;
			const start = layout.graphemeStart(index);
			const isTab = layout.graphemeEnd(index) - start === 1 && text.charCodeAt(start) === TAB;
			const cellWidth = isTab ? TAB_WIDTH : width;
			if (col + cellWidth > cut) {
				return cut >= 0 && targetCol === col ? deepestSpanAtOffset(content.nodes, start) : undefined;
			}
			if (targetCol >= col && targetCol < col + cellWidth) {
				if (!isTab && (blockRect.x + col < clipLeft || blockRect.x + col + cellWidth > clipRight)) {
					return undefined;
				}
				return deepestSpanAtOffset(content.nodes, start);
			}
			col += width;
		}
		return undefined;
	});
}

export interface SelectableText {
	readonly layout: TextLayout;
	readonly ranges: readonly number[];
}

export function selectableText(block: TextBlock, selectable: boolean): SelectableText {
	const layout = layOut(block[contentSymbol], Math.max(1, block[layoutSymbol].rect.width));
	const { runs, renderedText } = block[contentSymbol];
	const ranges: number[] = [];
	for (let index = 0; index < runs.length; index++) {
		const { start, style } = runs[index]!;
		if (!(style.userSelect === undefined ? selectable : style.userSelect !== "none")) continue;
		const end = runs[index + 1]?.start ?? renderedText.length;
		if (ranges.at(-1) === start) ranges[ranges.length - 1] = end;
		else ranges.push(start, end);
	}
	return { layout, ranges };
}

export function isTextSelectable(block: TextBlock, renderedOffset: number): boolean {
	const content = block[contentSymbol];
	if (content.stale) flatten(content);
	const own = content.runs[runIndexAt(content.runs, renderedOffset)]?.style.userSelect;
	if (own !== undefined) return own !== "none";
	for (let parent = block.parent; parent; parent = parent.parent) {
		const inherited = parent[layoutSymbol].style.userSelect;
		if (inherited !== undefined) return inherited !== "none";
	}
	return true;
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

	override getClientRects(start?: number, end?: number): readonly Rect[] {
		if (start === undefined && end === undefined) return super.getClientRects();
		const blockRect = this.getBoundingClientRect();
		if (blockRect.width === 0 && blockRect.height === 0) return [];
		const content = this[contentSymbol];
		return withTemporaryText(() => {
			const layout = layOut(content, Math.max(1, blockRect.width));
			const length = layout.text.length;
			const rawStart = Math.max(0, Math.min(length, start ?? 0));
			const rawEnd = Math.max(0, Math.min(length, end ?? rawStart));
			const from = Math.min(rawStart, rawEnd);
			const to = Math.max(rawStart, rawEnd);
			if (from === to) {
				const pos = layout.positionAt(from);
				return [{ x: blockRect.x + pos.column, y: blockRect.y + pos.line, width: 1, height: 1 }];
			}
			const rects: Rect[] = [];
			const { lines } = layout;
			for (let line = layout.lineIndexAt(from); line < lines.length && lines[line]!.start < to; line++) {
				const { start: lineStart, end: lineEnd } = lines[line]!;
				let x = 0;
				let left = Number.POSITIVE_INFINITY;
				let right = 0;
				for (let index = layout.graphemeIndexAt(lineStart); layout.graphemeStart(index) < lineEnd; index++) {
					const offset = layout.graphemeStart(index);
					const width = layout.graphemeWidth(index);
					if (offset >= from && offset < to && width > 0) {
						left = Math.min(left, x);
						right = Math.max(right, x + width);
					}
					x += width;
				}
				if (left < right) {
					rects.push({ x: blockRect.x + left, y: blockRect.y + line, width: right - left, height: 1 });
				}
			}
			return rects;
		});
	}

	/** @internal */
	override [styleChangedSymbol](key: PropertyKey): void {
		if (key !== "cursor") changed(this[contentSymbol]);
		super[styleChangedSymbol](key);
	}
}

/** A stretch of text inside a TextBlock. With an href it is a link, as <a href> is. */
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
	override [styleChangedSymbol](key: PropertyKey): void {
		if (key === "cursor") {
			hostOf(this)?.requestRender();
			return;
		}
		repaintText(this);
	}

	/** The smallest box around the cells the span's text covers, which can take more than one row. */
	override getBoundingClientRect(): Rect {
		const empty = { x: 0, y: 0, width: 0, height: 0 };
		let block: Element | null = this;
		for (; block instanceof Span; block = block.parent) {
			if (block.hidden) return empty;
		}
		if (!(block instanceof TextBlock)) return empty;
		const blockRect = block.getBoundingClientRect();
		if (blockRect.width === 0) return empty;
		const content = block[contentSymbol];
		const bounds = withTemporaryText(() => {
			const layout = layOut(content, blockRect.width);
			const { renderedStart, renderedEnd } = this[contentSymbol];
			return textBounds(layout, renderedStart, renderedEnd);
		});
		if (!bounds) return empty;
		return { ...bounds, x: blockRect.x + bounds.x, y: blockRect.y + bounds.y };
	}
}
