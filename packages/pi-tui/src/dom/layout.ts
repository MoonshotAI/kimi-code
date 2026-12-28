import { allocateStackSizes, clampSize, type StackSizing } from "../components/stack.ts";
import type { TuiDocument } from "./document.ts";
import {
	Box,
	type BaseBoxStyle,
	bordersOf,
	type CanvasHooks,
	clampedScrollOffset,
	dispatchEvent,
	type Element,
	EMPTY_RECT,
	ensureExtras,
	hooksSymbol,
	insetsOf,
	intersect,
	invalidateLayout,
	type LayoutExtras,
	type LayoutHooks,
	type LayoutNode,
	layoutSymbol,
	NO_DIRTY_CHILD,
	NOT_MEASURED,
	overflowProofSymbol,
	queueResizeCheck,
	PlacedRect,
	type Rect,
	requestFocusReveal,
	rootOf,
	ScrollView,
	scrollbarRows,
	scrollMetricsSymbol,
	scrollIntoViewNow,
	scrollViewsToFocus,
	topLayerHooksOf,
	viewsShowFocus,
} from "./element.ts";
import { TuiEvent } from "./events.ts";
import { capturingRenderRequests, deliverResizeObservations } from "./resize-observer.ts";
import { inDocumentFrame, textSweepSymbol } from "./text.ts";

export function canvasHooksOf(element: Element): CanvasHooks | undefined {
	const hooks = element[hooksSymbol];
	return hooks !== undefined && isCanvasHooks(hooks) ? hooks : undefined;
}

function isCanvasHooks(hooks: LayoutHooks): hooks is CanvasHooks {
	return "paint" in hooks;
}

/** Children of a row that share a line, which are all of them unless the row wraps. */
interface RowLine {
	readonly widths: number[];
	readonly naturalHeights: number[];
	height: number;
}

interface RowPlan {
	readonly lines: readonly RowLine[];
	readonly height: number;
}

/** The children of a column from some index on, at the heights they take when the column does not resize them. */
interface ColumnFlow {
	readonly top: number;
	readonly heights: number[];
	/** The bottom of the last visible child, or the top of the content when the column has none. */
	readonly bottom: number;
}

/** Where a box puts its children: the screen position their rects start at, and the part of the screen they show in. */
export interface ContentFrame {
	readonly x: number;
	readonly y: number;
	readonly clip: Rect;
}

/**
 * Lays out the elements that changed since the last layout, and those that cannot say whether they changed. Polled
 * leaves are measured again first, unless `pollLeaves` is false because nothing they show can have changed since the
 * last layout. A ScrollView lays its content out as if it were not scrolled; painting subtracts its scrollLeft and
 * scrollTop.
 *
 * The views around the element that has the focus scroll with a layout that would take it, or its caret, out of them. One
 * that the user scrolled away stays away.
 */
export function layoutDocument(document: TuiDocument, columns: number, rows: number, pollLeaves = true): void {
	const { root } = document;
	const extras = ensureExtras(root[layoutSymbol]);
	extras.size = { width: columns, height: rows };
	if (root.hidden) {
		clearLayout(root);
		extras.outdated = false;
		return;
	}
	const layOut = (pollsLeaves: boolean): void => placeDocument(root, columns, rows, pollsLeaves);
	inDocumentFrame(document[textSweepSymbol], () => {
		layOut(pollLeaves);
		deliverResizeObservations(root, () => layOut(false));
		deliverScrollEvents(root, () => {
			layOut(false);
			deliverResizeObservations(root, () => layOut(false));
		});
	});
}

/**
 * Lays the document out again in the size it was last given, for a reader that cannot wait for the next frame. As in a
 * browser, what observes sizes and scrolling hears of it with that frame. Does nothing before a size is known.
 */
export function refreshLayout(document: TuiDocument, pollLeaves = true): void {
	const { root } = document;
	const size = root[layoutSymbol].extras?.size;
	if (size === undefined || root.hidden) return;
	inDocumentFrame(document[textSweepSymbol], () => placeDocument(root, size.width, size.height, pollLeaves));
}

function placeDocument(root: Box, columns: number, rows: number, pollsLeaves: boolean): void {
	const extras = ensureExtras(root[layoutSymbol]);
	const outer = extras.layingOut;
	extras.layingOut = true;
	extras.outdated = false;
	try {
		const focused = extras.activeElement ?? undefined;
		const followsFocus = focused !== undefined && viewsShowFocus(focused);
		if (pollsLeaves) poll(root);
		placeOrForget(root, 0, 0, columns, rows);
		layoutTopLayer(root, columns, rows);
		const waitsForRoom = followsFocus && !scrollViewsToFocus(focused);
		applyScrollRequests(root);
		if (waitsForRoom) requestFocusReveal(focused);
	} finally {
		extras.layingOut = outer;
	}
}

function deliverScrollEvents(root: Box, layOut: () => void): void {
	const extras = root[layoutSymbol].extras;
	const host = extras?.host;
	const views = extras?.scrolledViews;
	if (!extras || host === undefined || views === undefined) return;
	extras.scrolledViews = undefined;
	const changed = capturingRenderRequests(extras, host, () => {
		for (const view of views) if (rootOf(view) === root) dispatchEvent(view, new TuiEvent("scroll"));
	});
	if (!changed) return;
	layOut();
	if (extras.scrolledViews !== undefined) host.requestRender();
}

/** Places the elements of the top layer, in the order they were shown, once the elements they anchor to are placed. */
function layoutTopLayer(root: Box, columns: number, rows: number): void {
	const stack = root[layoutSymbol].extras?.topLayer;
	if (!stack) return;
	for (const element of stack) {
		const rect = topLayerHooksOf(element).placeInTopLayer(columns, rows);
		if (rect === undefined || rect.width <= 0 || rect.height <= 0) clearLayout(element);
		else placeOrForget(element, rect.x, rect.y, rect.width, rect.height);
	}
}

function applyScrollRequests(root: Box): void {
	const extras = root[layoutSymbol].extras;
	const requests = extras?.scrollRequests;
	if (!extras || !requests) return;
	extras.scrollRequests = undefined;
	const { activeElement } = extras;
	for (const [target, alignment] of requests) {
		if (target !== null) {
			if (rootOf(target) === root) scrollIntoViewNow(target, alignment);
		} else if (activeElement && !scrollViewsToFocus(activeElement)) requestFocusReveal(activeElement);
	}
}

/** The element withStandaloneLayout() lays out, which is out of the view around it for that long; see syncSideways(). */
let standalone: Element | undefined;

export function withStandaloneLayout<T>(element: Element, width: number, use: (rect: Rect) => T): T {
	poll(element);
	const node = element[layoutSymbol];
	const { rect: placed, sideways } = node;
	const overhang = node.extras?.overhang ?? 0;
	const outer = standalone;
	standalone = element;
	try {
		const ownWidth = node.style.width ?? width;
		const height = flowHeight(element, ownWidth, styleSizing(element, "column"));
		placeOrForget(element, 0, 0, ownWidth, height);
		return use({ x: 0, y: 0, width: ownWidth, height });
	} finally {
		standalone = outer;
		const same = !sideways && placed.width === node.rect.width && placed.height === node.rect.height;
		if (placed === EMPTY_RECT || same) node.rect = placed;
		else placeOrForget(element, placed.x, placed.y, placed.width, placed.height, placed.width - overhang);
	}
}

export { clampedScrollOffset };

/**
 * Where the box puts its children, from the box's own place on screen and the part of it that shows. The children
 * show inside its content box, which in a ScrollView leaves out the column and the row it keeps for scroll bars.
 */
export function contentFrame(box: Box, rect: Rect, clip: Rect): ContentFrame {
	const scrolls = box instanceof ScrollView;
	const offset = clampedScrollOffset(box);
	const x = rect.x - offset.left;
	const y = rect.y - offset.top;
	if (box[hooksSymbol]?.clipsAtRect?.()) return { x, y, clip };
	const insets = insetsOf(box[layoutSymbol].style);
	const width = scrolls ? box[hooksSymbol].contentWidth(rect.width) : rect.width;
	const height = scrolls ? rect.height - scrollbarRows(box) : rect.height;
	return {
		x,
		y,
		clip: intersect(clip, {
			x: rect.x + insets.left,
			y: rect.y + insets.top,
			width: width - insets.left - insets.right,
			height: height - insets.top - insets.bottom,
		}),
	};
}

export function screenRect(frame: ContentFrame, rect: Rect): Rect {
	return { x: frame.x + rect.x, y: frame.y + rect.y, width: rect.width, height: rect.height };
}

/** Where a child shows on screen, in a box whose content starts at `frame`: moved by its insets when it is in flow. */
export function childScreenRect(frame: { readonly x: number; readonly y: number }, node: LayoutNode): Rect {
	const { x, y, width, height } = node.rect;
	return { x: frame.x + x + node.shiftX, y: frame.y + y + node.shiftY, width, height };
}

/** The columns a box has for its content where it is placed `width` columns wide. */
function innerWidth(box: Box, width: number): number {
	const insets = insetsOf(box[layoutSymbol].style);
	const contentWidth = box instanceof ScrollView ? box[hooksSymbol].contentWidth(width) : width;
	return contentWidth - insets.left - insets.right;
}

/**
 * The columns a box has for its content where it is measured, `width` columns wide and as tall as it asks to be: a view
 * then shows all its content, so it keeps a column for a scroll bar only when it always does.
 */
function measuredInnerWidth(box: Box, width: number): number {
	const { style, extras } = box[layoutSymbol];
	const insets = insetsOf(style);
	const gutter = box instanceof ScrollView && !extras?.hideScrollbar && alwaysKeepsGutter(style) ? 1 : 0;
	return width - gutter - insets.left - insets.right;
}

function alwaysKeepsGutter(style: LayoutNode["style"]): boolean {
	return style.scrollbarGutter === "stable" && style.overflowY !== "hidden";
}

/**
 * Whether the view keeps a column for the scroll bar down its side, in the box it was just given: always when its gutter
 * is stable, and else when its content, laid out without the bar, is taller than the view. What the content does beside
 * the bar does not count, so a view whose content would fit again there does not go back and forth. `from` is the first
 * child that changed since the last layout.
 */
function keepsGutter(view: ScrollView, from: number): boolean {
	const { rect, style, extras } = view[layoutSymbol];
	if (extras?.hideScrollbar || style.overflowY === "hidden") return false;
	if (alwaysKeepsGutter(style)) return true;
	const insets = insetsOf(style);
	const width = rect.width - insets.left - insets.right;
	return width > 1 && overflowsWithin(view, from, width, rect.height - insets.top - insets.bottom);
}

/** Whether the content of the view is taller than `height` rows when it is `width` columns wide. */
function overflowsWithin(view: ScrollView, from: number, width: number, height: number): boolean {
	const node = view[layoutSymbol];
	const { children, style, extras } = node;
	const rows = height - (scrollsSideways(view) ? scrollbarRows(view, contentColumns(view, width), width) : 0);
	if (style.flexDirection === "row") return planRow(view, width).height > rows;
	const gap = rowGapOf(style);
	if ((extras?.shrinkingChildren ?? 0) > 0) {
		const asked = visibleChildren(view).map((child) => flowHeight(child, columnChildWidth(style, child, width)));
		return extent(asked, gap) > rows && extent(allocateHeights(view, asked, rows, gap), gap) > rows;
	}
	// A view that follows a long text looks at the first screenful of it only, and only when something in that changed.
	const proof = view[overflowProofSymbol];
	if (proof && proof.width === width && proof.rows > rows && from >= proof.children) return true;
	view[overflowProofSymbol] = undefined;
	let used = -gap;
	for (const [index, child] of children.entries()) {
		if (!child[layoutSymbol].inFlow) continue;
		used += gap + flowHeight(child, columnChildWidth(style, child, width));
		if (used <= rows) continue;
		view[overflowProofSymbol] = { width, children: index + 1, rows: used };
		return true;
	}
	return false;
}

/** The width of a child of a column with `width` columns: all of them, unless it sets its own or is not stretched. */
function columnChildWidth(column: BaseBoxStyle, child: Element, width: number): number {
	const own = child[layoutSymbol].style.width;
	if (own !== undefined) return own;
	return stretches(column.alignItems) ? width : Math.min(width, intrinsicWidth(child, width));
}

function stretches(align: BaseBoxStyle["alignItems"]): boolean {
	return align === undefined || align === "stretch";
}

/** Whether the children in the flow of a box get as wide as text in them that does not wrap; see nowrapWidth(). */
function scrollsSideways(box: Element): boolean {
	const node = box[layoutSymbol];
	return box instanceof ScrollView ? node.style.overflowX === "auto" : node.sideways;
}

/**
 * Has the element laid out from the start again when it came into, or left, a view that scrolls sideways. A box that
 * sets its width takes its content out of the view: it cuts what does not fit, as it does anywhere else.
 */
function syncSideways(element: Element): void {
	const node = element[layoutSymbol];
	const { parent, style } = node;
	const sideways =
		parent !== null &&
		element !== standalone &&
		node.inFlow &&
		scrollsSideways(parent) &&
		style.width === undefined &&
		!measuresItself(element);
	if (sideways === node.sideways) return;
	node.sideways = sideways;
	node.dirty = true;
	node.firstDirtyChild = 0;
	node.naturalHeightAt = NOT_MEASURED;
}

/** Whether a box works its size out itself, as a table does, instead of taking the size of its children. */
function measuresItself(element: Element): boolean {
	return element instanceof Box && element[hooksSymbol]?.naturalHeight !== undefined;
}

function visibleChildren(box: Box): Element[] {
	return box[layoutSymbol].children.filter((child) => child[layoutSymbol].inFlow);
}

/**
 * Whether the parent leaves the child out of its flow: a hidden child loses its layout, a top-layer one keeps its own,
 * and the parent places an absolutely positioned one after the others.
 */
function leftOut(child: Element): boolean {
	const node = child[layoutSymbol];
	if (node.inFlow) return false;
	if (!node.topLayer && !node.placedAbsolutely) clearLayout(child);
	return true;
}

function isVolatile(node: LayoutNode): boolean {
	return node.extras?.layoutChanges === "volatile";
}

function sizingOf(child: Element, direction: "row" | "column"): StackSizing {
	return child[layoutSymbol].extras?.sizing ?? styleSizing(child, direction);
}

function styleSizing(element: Element, direction: "row" | "column"): StackSizing {
	const { style } = element[layoutSymbol];
	const row = direction === "row";
	return {
		basis: style.flexBasis,
		grow: style.flexGrow,
		shrink: style.flexShrink,
		minSize: row ? style.minWidth : style.minHeight,
		maxSize: row ? style.maxWidth : style.maxHeight,
	};
}

/** The columns that a child of a row keeps in a view that scrolls sideways. In a browser it keeps its longest word. */
const KEPT_IN_ROW = 10;

/**
 * The widths of children of a row in `available` columns, or before they grow or shrink. In a view that scrolls
 * `sideways` each has a minimum, as a flex item in CSS does: text in it that does not wrap, or else KEPT_IN_ROW if it
 * is that wide, up to its maxWidth.
 */
function rowWidths(
	children: readonly Element[],
	available: number | undefined,
	gap: number,
	width: number,
	sideways: boolean,
): number[] {
	const bases = children.map((child) => {
		const { extras, style } = child[layoutSymbol];
		const sizing = extras?.sizing;
		const basis = sizing ? sizing.basis : style.flexBasis;
		return typeof basis === "number" ? basis : intrinsicWidth(child, width);
	});
	const items = children.map((child) => {
		const item = sizingOf(child, "row");
		if (!sideways) return item;
		const kept = Math.max(nowrapWidth(child, width), Math.min(KEPT_IN_ROW, intrinsicWidth(child, width)));
		return { ...item, minSize: Math.max(item.minSize ?? 0, Math.min(kept, item.maxSize ?? kept)) };
	});
	// Copied into a new array of small integers. Optimized code can hand back the sizes in a double array, and
	// storing the heap numbers read from it makes V8 widen the fields of rects and layout nodes to doubles and drop
	// the layout and paint code it compiled. Pushing keeps small-integer elements; a `map` can still produce doubles.
	const widths: number[] = [];
	for (const size of allocateStackSizes(items, bases, available, gap)) widths.push(size | 0);
	return widths;
}

/** The height a child of a column takes when the column neither grows nor shrinks it. */
function flowHeight(child: Element, width: number, item = sizingOf(child, "column")): number {
	const basis = typeof item.basis === "number" ? item.basis : naturalHeight(child, width);
	return clampSize(basis, item);
}

function extent(sizes: readonly number[], gap: number): number {
	return sizes.reduce((sum, size) => sum + size, 0) + Math.max(0, sizes.length - 1) * gap;
}

function rowGapOf({ rowGap, gap }: BaseBoxStyle): number {
	return rowGap ?? gap ?? 0;
}

export function columnGapOf({ columnGap, gap }: BaseBoxStyle): number {
	return columnGap ?? gap ?? 0;
}

/** The first child of a column whose place has to be worked out again, when the column is laid out at `width`. */
function resumeIndex(node: LayoutNode, from: number, width: number): number {
	if (isVolatile(node) || node.flowWidth !== width || packingOf(node.style) !== "start") return 0;
	return Math.max(0, Math.min(from, node.children.length));
}

/**
 * Children before `start` keep the places they took when the column was last laid out at this width, and measuring
 * the column's natural height reads them too. They are where the children would flow to: resumeIndex starts past 0
 * only when that layout gave each child the height it asks for, and nothing before `start` changed since.
 */
function flowColumn(node: LayoutNode, start: number, width: number, contentTop: number): ColumnFlow {
	const { children, style } = node;
	const gap = rowGapOf(style);
	let y = contentTop;
	let bottom = contentTop;
	for (let index = start - 1; index >= 0; index--) {
		const previous = children[index]!;
		if (!previous[layoutSymbol].inFlow) continue;
		const rect = previous[layoutSymbol].rect;
		bottom = rect.y + rect.height;
		y = bottom + gap;
		break;
	}
	const top = y;
	const heights: number[] = [];
	for (let index = start; index < children.length; index++) {
		const child = children[index]!;
		if (!child[layoutSymbol].inFlow) continue;
		const height = flowHeight(child, columnChildWidth(style, child, width));
		heights.push(height);
		bottom = y + height;
		y = bottom + gap;
	}
	return { top, heights, bottom };
}

function planRow(box: Box, width: number, height?: number): RowPlan {
	const { style } = box[layoutSymbol];
	const children = visibleChildren(box);
	const gap = columnGapOf(style);
	const sideways = scrollsSideways(box);
	const lines = (style.flexWrap === "wrap" ? wrapLines(children, width, gap, sideways) : [children]).map((line) =>
		planLine(line, width, gap, sideways),
	);
	const rowGap = rowGapOf(style);
	const natural = extent(
		lines.map((line) => line.height),
		rowGap,
	);
	if (height === undefined) return { lines, height: natural };
	if (style.flexWrap === "wrap") stretchLines(lines, height - natural);
	else lines[0]!.height = height;
	return { lines, height };
}

/** Splits the children of a row into lines, each up to the first child that no longer fits, but of one at least. */
function wrapLines(children: readonly Element[], width: number, gap: number, sideways: boolean): Element[][] {
	const sizes = rowWidths(children, undefined, gap, width, sideways);
	const lines: Element[][] = [];
	let used = 0;
	for (const [index, child] of children.entries()) {
		const withChild = used + gap + sizes[index]!;
		if (index > 0 && withChild <= width) {
			lines.at(-1)!.push(child);
			used = withChild;
		} else {
			lines.push([child]);
			used = sizes[index]!;
		}
	}
	return lines;
}

function planLine(children: readonly Element[], width: number, gap: number, sideways: boolean): RowLine {
	const widths = rowWidths(children, width, gap, width, sideways);
	const naturalHeights = children.map((child, index) => naturalHeight(child, Math.max(1, widths[index]!)));
	const height = naturalHeights.reduce((max, size, index) => (widths[index]! > 0 ? Math.max(max, size) : max), 0);
	return { widths, naturalHeights, height };
}

/** Shares the rows left in a box between its lines, rounded to whole rows where Chrome snaps their edges to pixels. */
function stretchLines(lines: readonly RowLine[], free: number): void {
	if (free <= 0) return;
	const edge = (index: number): number => Math.round((free * index) / lines.length);
	for (const [index, line] of lines.entries()) line.height += edge(index + 1) - edge(index);
}

export function naturalHeight(element: Element, width: number): number {
	syncSideways(element);
	const node = element[layoutSymbol];
	if (node.style.height !== undefined) return node.style.height;
	if (node.naturalHeightAt === width) return node.naturalHeight;
	const height = measureNaturalHeight(element, width);
	if (!isVolatile(node)) {
		node.naturalHeightAt = width;
		node.naturalHeight = height;
	}
	return height;
}

function measureNaturalHeight(element: Element, width: number): number {
	const canvas = canvasHooksOf(element);
	if (canvas) return canvas.measureHeight(Math.max(1, width));
	if (!(element instanceof Box)) return 0;
	const measureHeight = element[hooksSymbol]?.naturalHeight;
	if (measureHeight) return measureHeight(width);
	const node = element[layoutSymbol];
	const insets = insetsOf(node.style);
	const childWidth = Math.max(1, measuredInnerWidth(element, width));
	const bar =
		element instanceof ScrollView && scrollsSideways(element)
			? scrollbarRows(element, contentColumns(element, childWidth), childWidth)
			: 0;
	if (node.style.flexDirection === "row") {
		return insets.top + planRow(element, childWidth).height + insets.bottom + bar;
	}
	const start = resumeIndex(node, node.firstDirtyChild, childWidth);
	return flowColumn(node, start, childWidth, insets.top).bottom + insets.bottom + bar;
}

/** The columns that the children of a view that scrolls sideways reach across when they are laid out at `width`. */
function contentColumns(view: ScrollView, width: number): number {
	const { style } = view[layoutSymbol];
	if (style.flexDirection === "row") {
		const gap = columnGapOf(style);
		return planRow(view, width).lines.reduce((max, line) => Math.max(max, extent(line.widths, gap)), 0);
	}
	return visibleChildren(view).reduce(
		(max, child) => Math.max(max, sidewaysWidth(child, columnChildWidth(style, child, width))),
		0,
	);
}

/** The width a child of a column takes in a view that scrolls sideways, where its parent has `room` for it. */
function sidewaysWidth(child: Element, room: number): number {
	return Math.max(room, nowrapWidth(child, room));
}

/**
 * The least columns the element takes in a view that scrolls sideways and has `room` for it: those that text in it that
 * does not wrap needs to show whole, and those that children of a row in it keep, with the padding and borders around
 * them. Text cut with an ellipsis takes none, nor does a view, which scrolls itself. An element that sets its width
 * keeps it.
 */
function nowrapWidth(element: Element, room: number): number {
	const node = element[layoutSymbol];
	const { style, extras } = node;
	const box = element instanceof Box;
	if (!box && (style.textWrap !== "nowrap" || style.textOverflow === "ellipsis")) return 0;
	// The text of a block is as wide in any room, and measuring it again may take laying it out again.
	const at = box ? room : 0;
	if (extras?.nowrapWidthAt === at) return extras.nowrapWidth;
	const needed = box ? boxNowrapWidth(element, room) : (canvasHooksOf(element)?.measureWidth(room) ?? 0);
	const measured = Math.min(needed, style.width ?? needed);
	const cached = ensureExtras(node);
	cached.nowrapWidthAt = at;
	cached.nowrapWidth = measured;
	return measured;
}

function boxNowrapWidth(box: Box, room: number): number {
	if (box instanceof ScrollView || measuresItself(box)) return 0;
	const { style } = box[layoutSymbol];
	const inner = Math.max(1, measuredInnerWidth(box, room));
	const children = visibleChildren(box);
	const insets = insetsOf(style);
	const row = style.flexDirection === "row";
	const gap = columnGapOf(style);
	const least = row ? rowWidths(children, 0, gap, inner, true) : children.map((child) => nowrapWidth(child, inner));
	const across =
		row && style.flexWrap !== "wrap" ? extent(least, gap) : least.reduce((max, size) => Math.max(max, size), 0);
	return insets.left + across + insets.right;
}

export function intrinsicWidth(element: Element, width: number): number {
	const node = element[layoutSymbol];
	if (node.style.width !== undefined) return node.style.width;
	const cached = node.extras;
	if (cached && cached.intrinsicWidthAt === width) return cached.intrinsicWidth;
	const measured = measureIntrinsicWidth(element, width);
	if (!isVolatile(node)) {
		const extras = ensureExtras(node);
		extras.intrinsicWidthAt = width;
		extras.intrinsicWidth = measured;
	}
	return measured;
}

function measureIntrinsicWidth(element: Element, width: number): number {
	const canvas = canvasHooksOf(element);
	if (canvas) return canvas.measureWidth(width);
	if (!(element instanceof Box)) return 0;
	const measureWidth = element[hooksSymbol]?.intrinsicWidth;
	if (measureWidth) return measureWidth(width);
	const { style } = element[layoutSymbol];
	const children = visibleChildren(element);
	const inner = measuredInnerWidth(element, width);
	const childWidth = Math.max(1, inner);
	const gap = columnGapOf(style);
	const used =
		style.flexDirection === "row"
			? extent(rowWidths(children, undefined, gap, childWidth, false), gap)
			: children.reduce((max, child) => Math.max(max, intrinsicWidth(child, childWidth)), 0);
	return width - inner + used;
}

/**
 * Measures the polled leaves in the subtree again where their measurements are cached: a leaf whose measurements
 * changed is laid out again with its ancestors, and any other one that is placed runs beforeLayout again at its place,
 * so it paints what changed in it. Hidden leaves are measured too, because a box can show a hidden child as it is laid
 * out, after the poll, as WidthSwitch does when it chooses by width, and then places the child at the height cached
 * for it. Returns whether the subtree has a polled leaf.
 */
function poll(element: Element): boolean {
	const node = element[layoutSymbol];
	const { extras } = node;
	if (!extras) return false;
	if (extras.layoutChanges === "polled") {
		pollLeaf(element, node, extras);
		return true;
	}
	if (!extras.containsPolled) return false;
	let contains = false;
	for (const child of node.children) {
		if (poll(child)) contains = true;
	}
	extras.containsPolled = contains;
	return contains;
}

function pollLeaf(element: Element, node: LayoutNode, extras: LayoutExtras): void {
	const canvas = canvasHooksOf(element);
	if (!canvas) return;
	canvas.beforePoll?.();
	const heightAt = node.naturalHeightAt;
	const widthAt = extras.intrinsicWidthAt;
	if (
		(heightAt !== NOT_MEASURED && canvas.measureHeight(Math.max(1, heightAt)) !== node.naturalHeight) ||
		(widthAt !== NOT_MEASURED && canvas.measureWidth(widthAt) !== extras.intrinsicWidth)
	) {
		invalidateLayout(element);
	} else if (node.rect !== EMPTY_RECT) {
		canvas.beforeLayout?.(node.rect);
	}
}

export function clearLayout(element: Element): void {
	const node = element[layoutSymbol];
	if (node.rect === EMPTY_RECT) return;
	node.rect = EMPTY_RECT;
	node.flowWidth = -1;
	if (node.mayBeObserved) queueResizeCheck(element);
	for (const child of node.children) clearLayout(child);
}

function placeOrForget(element: Element, x: number, y: number, width: number, height: number, room = width): void {
	try {
		placeElement(element, x, y, width, height, room);
	} catch (error) {
		forgetLayout(element);
		invalidateLayout(element);
		throw error;
	}
}

function forgetLayout(element: Element): void {
	const node = element[layoutSymbol];
	node.dirty = true;
	node.firstDirtyChild = 0;
	node.flowWidth = -1;
	for (const child of node.children) forgetLayout(child);
}

/**
 * Places the element in its parent and lays out whatever changed inside it. Returns whether it has to be laid out
 * again on the next frame: it, or an element it placed inside it, is volatile, or something in it changed while it
 * was laid out. The parent then lowers its firstDirtyChild to the element's index, so the parent returns true as
 * well. The element lays its content out in `room` columns, fewer than its width where only text that does not wrap
 * is wider.
 */
function placeElement(element: Element, x: number, y: number, width: number, height: number, room = width): boolean {
	syncSideways(element);
	const node = element[layoutSymbol];
	const placed = node.rect;
	const overhang = width - room;
	const sameRoom = (node.extras?.overhang ?? 0) === overhang;
	if (
		!needsLayout(node) &&
		placed !== EMPTY_RECT &&
		placed.width === width &&
		placed.height === height &&
		sameRoom
	) {
		if (placed.x !== x || placed.y !== y) node.rect = new PlacedRect(x, y, width, height);
		return false;
	}
	const from = node.firstDirtyChild;
	if (!sameRoom) ensureExtras(node).overhang = overhang;
	node.rect = new PlacedRect(x, y, width, height);
	node.dirty = false;
	node.firstDirtyChild = NO_DIRTY_CHILD;
	if (node.mayBeObserved) queueResizeCheck(element);
	if (element instanceof Box) {
		element[hooksSymbol]?.beforeLayout?.(node.rect);
		placeContent(element, from);
	} else {
		canvasHooksOf(element)?.beforeLayout?.(node.rect);
	}
	return needsLayout(node);
}

function needsLayout(node: LayoutNode): boolean {
	return node.dirty || node.firstDirtyChild !== NO_DIRTY_CHILD || isVolatile(node);
}

function placeContent(box: Box, from: number): void {
	const node = box[layoutSymbol];
	const { rect, style } = node;
	const overhang = node.extras?.overhang ?? 0;
	if (box instanceof ScrollView) node.gutter = keepsGutter(box, from);
	const room = innerWidth(box, rect.width - overhang);
	// A box that got wider has room for its content, even where its padding and borders alone fill what it was given.
	const width = overhang > 0 ? Math.max(1, room) : room;
	if (width <= 0) {
		node.flowWidth = -1;
		for (const child of node.children) {
			const childNode = child[layoutSymbol];
			if (!childNode.topLayer && !childNode.placedAbsolutely) clearLayout(child);
		}
		if (box instanceof ScrollView) {
			const metrics = box[scrollMetricsSymbol];
			metrics.contentWidth = 0;
			metrics.contentHeight = 0;
		}
		if ((node.extras?.absoluteChildren ?? 0) > 0) placePositioned(box);
		return;
	}
	const insets = insetsOf(style);
	const row = style.flexDirection === "row";
	if (!(box instanceof ScrollView)) {
		const height = Math.max(0, rect.height - insets.top - insets.bottom);
		if (row) placeRow(box, width, height, insets.left, insets.top);
		else placeColumn(box, from, width, height, insets.left, insets.top);
	} else {
		const shrinks = (node.extras?.shrinkingChildren ?? 0) > 0;
		const packedColumn = !row && packingOf(style) !== "start";
		const sidewaysBar =
			packedColumn && scrollsSideways(box) ? scrollbarRows(box, contentColumns(box, width), width) : 0;
		const height =
			shrinks || packedColumn ? Math.max(0, rect.height - insets.top - insets.bottom - sidewaysBar) : undefined;
		const bottom = row
			? insets.top + placeRow(box, width, undefined, insets.left, insets.top)
			: placeColumn(box, from, width, height, insets.left, insets.top);
		box[hooksSymbol].afterLayout(bottom + insets.bottom, rect.height);
	}
	if ((node.extras?.absoluteChildren ?? 0) > 0) placePositioned(box);
}

function placePositioned(box: Box): void {
	const node = box[layoutSymbol];
	const { rect, style } = node;
	const borders = bordersOf(style);
	const insets = insetsOf(style);
	const width = Math.max(0, rect.width - borders.left - borders.right);
	const height = Math.max(0, rect.height - borders.top - borders.bottom);
	const contentWidth = Math.max(0, innerWidth(box, rect.width));
	const contentHeight = Math.max(0, rect.height - insets.top - insets.bottom);
	const row = style.flexDirection === "row";
	// Its place as the only child, which "space-between" puts at the start.
	const along = (free: number): number => packingOffset(style, free, false);
	const across = (free: number): number => alignOffset(style.alignItems, free);
	for (const [index, child] of node.children.entries()) {
		const childNode = child[layoutSymbol];
		if (!childNode.placedAbsolutely) continue;
		const own = childNode.style;
		const { top, right, bottom, left } = own;
		const horizontal = left !== undefined || right !== undefined;
		const vertical = top !== undefined || bottom !== undefined;
		const ownWidth = limitSize(
			own.width ??
				(left !== undefined && right !== undefined
					? width - left - right
					: intrinsicWidth(child, horizontal ? Math.max(0, width - (left ?? 0) - (right ?? 0)) : contentWidth)),
			own.minWidth,
			own.maxWidth,
		);
		const ownHeight = limitSize(
			own.height ??
				(top !== undefined && bottom !== undefined ? height - top - bottom : naturalHeight(child, ownWidth)),
			own.minHeight,
			own.maxHeight,
		);
		const x = horizontal
			? borders.left + (left ?? width - right! - ownWidth)
			: insets.left + (row ? along : across)(contentWidth - ownWidth);
		const y = vertical
			? borders.top + (top ?? height - bottom! - ownHeight)
			: insets.top + (row ? across : along)(contentHeight - ownHeight);
		if (placeElement(child, x, y, ownWidth, ownHeight)) node.firstDirtyChild = Math.min(node.firstDirtyChild, index);
	}
}

/** How far alignItems moves a child across its box from the start, when the child leaves `free` cells there. */
function alignOffset(align: BaseBoxStyle["alignItems"], free: number): number {
	return align === "center" ? Math.floor(free / 2) : align === "end" || align === "flex-end" ? free : 0;
}

/** `size` within the min and max sizes a style sets, and not below 0. */
export function limitSize(size: number, min: number | undefined, max: number | undefined): number {
	return Math.max(0, min ?? 0, Math.min(max ?? Number.MAX_SAFE_INTEGER, size));
}

/** Places the children of a row and returns the height its lines take. */
function placeRow(box: Box, width: number, height: number | undefined, left: number, top: number): number {
	const node = box[layoutSymbol];
	const { style, children } = node;
	node.flowWidth = -1;
	const plan = planRow(box, width, height);
	const align = style.alignItems ?? "stretch";
	const gap = columnGapOf(style);
	const rowGap = rowGapOf(style);
	const scrolls = box instanceof ScrollView;
	const packing = packingOf(style);
	// The columns a line leaves free, which decide where its children go.
	const freeIn = (line: RowLine | undefined): number =>
		packing === "start" || line === undefined ? 0 : width - extent(line.widths, gap);
	let lineIndex = 0;
	let free = freeIn(plan.lines[0]);
	let x = left + packingOffset(style, free, scrolls);
	let y = top;
	let next = 0;
	for (const [index, child] of children.entries()) {
		if (leftOut(child)) continue;
		let line = plan.lines[lineIndex]!;
		if (next === line.widths.length) {
			y += line.height + rowGap;
			line = plan.lines[++lineIndex]!;
			free = freeIn(line);
			x = left + packingOffset(style, free, scrolls);
			next = 0;
		}
		const childWidth = line.widths[next]!;
		const spread = packing === "space-between" ? spreadOffset(free, next, line.widths.length) : 0;
		const stretch = align === "stretch" && child[layoutSymbol].style.height === undefined;
		const childHeight = stretch ? line.height : Math.min(line.height, line.naturalHeights[next]!);
		next++;
		const offset = alignOffset(align, line.height - childHeight);
		if (placeElement(child, x + spread, y + offset, childWidth, childHeight)) {
			node.firstDirtyChild = Math.min(node.firstDirtyChild, index);
		}
		x += childWidth + gap;
	}
	return plan.height;
}

/**
 * Places the children of a column and returns the bottom of the last visible one. A column whose children take the
 * heights they ask for carries on from its first changed child, as long as its width is unchanged.
 */
function placeColumn(
	box: Box,
	from: number,
	width: number,
	height: number | undefined,
	left: number,
	top: number,
): number {
	const node = box[layoutSymbol];
	const gap = rowGapOf(node.style);
	if (box[hooksSymbol]?.placesInFlow?.()) return placeInFlow(node, width, left, top, gap);
	const start = resumeIndex(node, from, width);
	const flow = flowColumn(node, start, width, top);
	const scrolls = box instanceof ScrollView;
	// A scroll view lets its children take the heights they ask for, unless they do not fit and some set flexShrink;
	// another column does when those heights, with the gaps, add up to its own, so nothing grows or shrinks. That is the
	// usual case: a box in a column is placed at the height it asks for.
	const used = flow.bottom - top;
	if (height === undefined || used === height || (scrolls && used < height)) {
		node.flowWidth = width;
		const free = height === undefined ? 0 : height - used;
		return placeColumnChildren(box, start, flow.top, flow.heights, left, width, gap, free) ?? flow.bottom;
	}
	const asked = start === 0 ? flow.heights : flowColumn(node, 0, width, top).heights;
	const heights = allocateHeights(box, asked, height, gap);
	node.flowWidth = -1;
	const free = height - extent(heights, gap);
	return placeColumnChildren(box, 0, top, heights, left, width, gap, free) ?? top;
}

/** The heights of the children of a column of `height` rows that ask for `asked`. In a view they only shrink if set to. */
function allocateHeights(box: Box, asked: readonly number[], height: number, gap: number): number[] {
	const scrolls = box instanceof ScrollView;
	const items = visibleChildren(box).map((child) => {
		const sizing = sizingOf(child, "column");
		return scrolls ? { ...sizing, shrink: sizing.shrink ?? 0 } : sizing;
	});
	return allocateStackSizes(items, asked, height, gap);
}

/** Where justifyContent packs children, with the names CSS has for the ends of any flex container left out. */
function packingOf({ justifyContent }: BaseBoxStyle): "start" | "end" | "center" | "space-between" {
	if (justifyContent === undefined || justifyContent === "flex-start") return "start";
	return justifyContent === "flex-end" ? "end" : justifyContent;
}

/** How far justifyContent moves the first child from the start, when the children leave `free` cells. */
function packingOffset(style: BaseBoxStyle, free: number, scrolls: boolean): number {
	const room = scrolls ? Math.max(0, free) : free;
	const packing = packingOf(style);
	return packing === "center" ? Math.floor(room / 2) : packing === "end" ? room : 0;
}

/** How far "space-between" moves the child at `index` of `count`, in whole cells, as Chrome snaps edges to pixels. */
function spreadOffset(free: number, index: number, count: number): number {
	return free > 0 && count > 1 ? Math.round((free * index) / (count - 1)) : 0;
}

/**
 * Places the children of a column from `start` on, in a column that has `free` rows more than they take, and returns the
 * bottom of the last one, or undefined when it placed none.
 */
function placeColumnChildren(
	box: Box,
	start: number,
	top: number,
	heights: readonly number[],
	left: number,
	width: number,
	gap: number,
	free: number,
): number | undefined {
	const node = box[layoutSymbol];
	const { children, style } = node;
	const sideways = scrollsSideways(box);
	const scrolls = box instanceof ScrollView;
	const spreads = packingOf(style) === "space-between";
	const aligns = !stretches(style.alignItems);
	let y = top + packingOffset(style, free, scrolls);
	let next = 0;
	let bottom: number | undefined;
	for (let index = start; index < children.length; index++) {
		const child = children[index]!;
		if (leftOut(child)) continue;
		const spread = spreads ? spreadOffset(free, next, heights.length) : 0;
		const height = heights[next++]!;
		const room = columnChildWidth(style, child, width);
		const childWidth = sideways ? sidewaysWidth(child, room) : room;
		const beside = scrolls ? Math.max(0, width - childWidth) : width - childWidth;
		const x = aligns ? left + alignOffset(style.alignItems, beside) : left;
		if (placeElement(child, x, y + spread, childWidth, height, room)) {
			node.firstDirtyChild = Math.min(node.firstDirtyChild, index);
		}
		bottom = y + spread + height;
		y += height + gap;
	}
	return bottom;
}

/** Places each visible child at the height it asks for, measured right before the child is placed. */
function placeInFlow(node: LayoutNode, width: number, left: number, top: number, gap: number): number {
	node.flowWidth = -1;
	let y = top;
	let bottom = top;
	for (const [index, child] of node.children.entries()) {
		if (leftOut(child)) continue;
		const childWidth = child[layoutSymbol].style.width ?? width;
		const height = flowHeight(child, childWidth);
		if (placeElement(child, left, y, childWidth, height)) node.firstDirtyChild = Math.min(node.firstDirtyChild, index);
		bottom = y + height;
		y = bottom + gap;
	}
	return bottom;
}
