import { allocateStackSizes, clampSize, type StackSizing } from "../components/stack.ts";
import type { TuiDocument } from "./document.ts";
import {
	Box,
	type BoxStyle,
	bordersOf,
	type CanvasHooks,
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
	if (root.hidden) {
		clearLayout(root);
		return;
	}
	inDocumentFrame(document[textSweepSymbol], () => {
		const extras = root[layoutSymbol].extras;
		const focused = extras?.activeElement ?? undefined;
		const followsFocus = focused !== undefined && viewsShowFocus(focused);
		if (pollLeaves) poll(root);
		placeOrForget(root, 0, 0, columns, rows);
		layoutTopLayer(root, columns, rows);
		const waitsForRoom = followsFocus && !scrollViewsToFocus(focused);
		applyScrollRequests(root);
		if (waitsForRoom) requestFocusReveal(focused);
	});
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

export function withStandaloneLayout<T>(element: Element, width: number, use: (rect: Rect) => T): T {
	poll(element);
	const node = element[layoutSymbol];
	const placed = node.rect;
	const ownWidth = columnChildWidth(element, width);
	const height = flowHeight(element, ownWidth, styleSizing(element, "column"));
	try {
		placeOrForget(element, 0, 0, ownWidth, height);
		return use({ x: 0, y: 0, width: ownWidth, height });
	} finally {
		if (placed === EMPTY_RECT || (placed.width === ownWidth && placed.height === height)) node.rect = placed;
		else placeOrForget(element, placed.x, placed.y, placed.width, placed.height);
	}
}

/**
 * Where the box puts its children, from the box's own place on screen and the part of it that shows. The children
 * show inside its content box, which in a ScrollView leaves out the column and the row it keeps for scroll bars.
 */
export function contentFrame(box: Box, rect: Rect, clip: Rect): ContentFrame {
	const scrolls = box instanceof ScrollView;
	const x = scrolls ? rect.x - box.scrollLeft : rect.x;
	const y = scrolls ? rect.y - box.scrollTop : rect.y;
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

function innerWidth(box: Box, width: number): number {
	const insets = insetsOf(box[layoutSymbol].style);
	const contentWidth = box instanceof ScrollView ? box[hooksSymbol].contentWidth(width) : width;
	return contentWidth - insets.left - insets.right;
}

function columnChildWidth(child: Element, width: number): number {
	return child[layoutSymbol].style.width ?? width;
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

function allocateMainAxis(
	children: readonly Element[],
	direction: "row" | "column",
	available: number | undefined,
	gap: number,
	measure: (child: Element) => number,
): number[] {
	const bases = children.map((child) => {
		const { extras, style } = child[layoutSymbol];
		const sizing = extras?.sizing;
		const basis = sizing ? sizing.basis : style.flexBasis;
		return typeof basis === "number" ? basis : measure(child);
	});
	const items = children.map((child) => sizingOf(child, direction));
	return allocateStackSizes(items, bases, available, gap);
}

/** The height a child of a column takes when the column neither grows nor shrinks it. */
function flowHeight(child: Element, width: number, item = sizingOf(child, "column")): number {
	const basis = typeof item.basis === "number" ? item.basis : naturalHeight(child, width);
	return clampSize(basis, item);
}

function extent(sizes: readonly number[], gap: number): number {
	return sizes.reduce((sum, size) => sum + size, 0) + Math.max(0, sizes.length - 1) * gap;
}

function rowGapOf({ rowGap, gap }: BoxStyle): number {
	return rowGap ?? gap ?? 0;
}

export function columnGapOf({ columnGap, gap }: BoxStyle): number {
	return columnGap ?? gap ?? 0;
}

/** The first child of a column whose place has to be worked out again, when the column is laid out at `width`. */
function resumeIndex(node: LayoutNode, from: number, width: number): number {
	if (isVolatile(node) || node.flowWidth !== width) return 0;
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
		const height = flowHeight(child, columnChildWidth(child, width));
		heights.push(height);
		bottom = y + height;
		y = bottom + gap;
	}
	return { top, heights, bottom };
}

function planRow(style: BoxStyle, children: readonly Element[], width: number, height?: number): RowPlan {
	const gap = columnGapOf(style);
	const lines =
		style.flexWrap === "wrap"
			? wrapLines(children, width, gap).map((line) => planLine(line, width, gap))
			: [planLine(children, width, gap)];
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
function wrapLines(children: readonly Element[], width: number, gap: number): Element[][] {
	const sizes = allocateMainAxis(children, "row", undefined, gap, (child) => intrinsicWidth(child, width));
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

function planLine(children: readonly Element[], width: number, gap: number): RowLine {
	const widths = allocateMainAxis(children, "row", width, gap, (child) => intrinsicWidth(child, width));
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
	const childWidth = Math.max(1, innerWidth(element, width));
	if (node.style.flexDirection === "row") {
		return insets.top + planRow(node.style, visibleChildren(element), childWidth).height + insets.bottom;
	}
	const start = resumeIndex(node, node.firstDirtyChild, childWidth);
	return flowColumn(node, start, childWidth, insets.top).bottom + insets.bottom;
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
	const inner = innerWidth(element, width);
	const measure = (child: Element): number => intrinsicWidth(child, Math.max(1, inner));
	const gap = columnGapOf(style);
	const used =
		style.flexDirection === "row"
			? extent(allocateMainAxis(children, "row", undefined, gap, measure), gap)
			: children.reduce((max, child) => Math.max(max, measure(child)), 0);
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
	for (const child of node.children) clearLayout(child);
}

function placeOrForget(element: Element, x: number, y: number, width: number, height: number): void {
	try {
		placeElement(element, x, y, width, height);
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
 * well.
 */
function placeElement(element: Element, x: number, y: number, width: number, height: number): boolean {
	const node = element[layoutSymbol];
	const placed = node.rect;
	if (!needsLayout(node) && placed !== EMPTY_RECT && placed.width === width && placed.height === height) {
		if (placed.x !== x || placed.y !== y) node.rect = new PlacedRect(x, y, width, height);
		return false;
	}
	const from = node.firstDirtyChild;
	node.rect = new PlacedRect(x, y, width, height);
	node.dirty = false;
	node.firstDirtyChild = NO_DIRTY_CHILD;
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
	const width = innerWidth(box, rect.width);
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
		const height = shrinks ? Math.max(0, rect.height - insets.top - insets.bottom) : undefined;
		const bottom = row
			? insets.top + placeRow(box, width, undefined, insets.left, insets.top)
			: placeColumn(box, from, width, height, insets.left, insets.top);
		box[hooksSymbol].afterLayout(bottom + insets.bottom, rect.height);
	}
	if ((node.extras?.absoluteChildren ?? 0) > 0) placePositioned(box);
}

/**
 * Places the children with position "absolute" by their insets from the box's padding box. On an axis without insets,
 * a child goes at the start of the box's content box, lined up across the box by alignItems.
 */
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
			: insets.left + (row ? 0 : alignOffset(style.alignItems, contentWidth - ownWidth));
		const y = vertical
			? borders.top + (top ?? height - bottom! - ownHeight)
			: insets.top + (row ? alignOffset(style.alignItems, contentHeight - ownHeight) : 0);
		if (placeElement(child, x, y, ownWidth, ownHeight)) node.firstDirtyChild = Math.min(node.firstDirtyChild, index);
	}
}

/** How far alignItems moves a child across its box from the start, when the child leaves `free` cells there. */
function alignOffset(align: BoxStyle["alignItems"], free: number): number {
	return align === "center" ? Math.floor(free / 2) : align === "end" ? free : 0;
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
	const plan = planRow(style, visibleChildren(box), width, height);
	const align = style.alignItems ?? "stretch";
	const gap = columnGapOf(style);
	const rowGap = rowGapOf(style);
	let lineIndex = 0;
	let x = left;
	let y = top;
	let next = 0;
	for (const [index, child] of children.entries()) {
		if (leftOut(child)) continue;
		let line = plan.lines[lineIndex]!;
		if (next === line.widths.length) {
			y += line.height + rowGap;
			line = plan.lines[++lineIndex]!;
			x = left;
			next = 0;
		}
		const childWidth = line.widths[next]!;
		const stretch = align === "stretch" && child[layoutSymbol].style.height === undefined;
		const childHeight = stretch ? line.height : Math.min(line.height, line.naturalHeights[next]!);
		next++;
		const offset = alignOffset(align, line.height - childHeight);
		if (placeElement(child, x, y + offset, childWidth, childHeight)) {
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
	if (height === undefined || flow.bottom - top === height || (scrolls && flow.bottom - top < height)) {
		node.flowWidth = width;
		placeColumnChildren(node, start, flow.top, flow.heights, left, width, gap);
		return flow.bottom;
	}
	const children = visibleChildren(box);
	const asked = start === 0 ? flow.heights : flowColumn(node, 0, width, top).heights;
	const items = children.map((child) => {
		const sizing = sizingOf(child, "column");
		return scrolls ? { ...sizing, shrink: sizing.shrink ?? 0 } : sizing;
	});
	const heights = allocateStackSizes(items, asked, height, gap);
	node.flowWidth = -1;
	placeColumnChildren(node, 0, top, heights, left, width, gap);
	return top + extent(heights, gap);
}

function placeColumnChildren(
	node: LayoutNode,
	start: number,
	top: number,
	heights: readonly number[],
	left: number,
	width: number,
	gap: number,
): void {
	const { children } = node;
	let y = top;
	let next = 0;
	for (let index = start; index < children.length; index++) {
		const child = children[index]!;
		if (leftOut(child)) continue;
		const height = heights[next++]!;
		if (placeElement(child, left, y, columnChildWidth(child, width), height)) {
			node.firstDirtyChild = Math.min(node.firstDirtyChild, index);
		}
		y += height + gap;
	}
}

/** Places each visible child at the height it asks for, measured right before the child is placed. */
function placeInFlow(node: LayoutNode, width: number, left: number, top: number, gap: number): number {
	node.flowWidth = -1;
	let y = top;
	let bottom = top;
	for (const [index, child] of node.children.entries()) {
		if (leftOut(child)) continue;
		const childWidth = columnChildWidth(child, width);
		const height = flowHeight(child, childWidth);
		if (placeElement(child, left, y, childWidth, height)) node.firstDirtyChild = Math.min(node.firstDirtyChild, index);
		bottom = y + height;
		y = bottom + gap;
	}
	return bottom;
}
