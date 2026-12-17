import type { ScrollView } from "./components/scroll-view.ts";
import { allocateStackSizes, visibleStackEntries } from "./components/stack.ts";
import {
	type BoxLayoutRect,
	getLayoutNode,
	type LayoutViewport,
	type StackLayoutEntry,
	type StackLayoutNode,
} from "./layout-node.ts";
import { cropKittyImageLine, getKittyImageMetadata, getMaxKittyImageRows, isImageLine } from "./terminal-image.ts";
import { type Component, CURSOR_MARKER, compositeTuiLine } from "./tui.ts";
import {
	extractAnsiCode,
	getActiveBackgroundAnsi,
	getGraphemeCellRange,
	sliceByColumn,
	visibleWidth,
} from "./utils.ts";

export const OSC133_ZONE_PREFIX = /^(?:\x1b\]133;[ABC](?:\x07|\x1b\\))+/;

export interface LayoutRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface LayoutBox {
	component: Component;
	rect: LayoutRect;
	clip: LayoutRect;
	children: LayoutBox[];
	parent?: LayoutBox;
	lines?: readonly string[];
	lineOffset?: number;
	scrollView?: ScrollView;
	/** The scroll view's content as lines; the scroll boxes of TuiDomScreen render the whole content on the first call. */
	scrollContentLines?(): readonly string[];
	scrollImageLines?(start: number, end: number): ReadonlyMap<number, string>;
	paintFrame?: (rect: BoxLayoutRect, clip: BoxLayoutRect, screen: string[], totalWidth: number) => void;
	layer: number;
}

/** Component output by width, as rendered for one layout frame. */
export type LayoutRenderCache = Map<Component, Map<number, readonly string[]>>;

export interface LayoutFrame {
	root: LayoutBox;
	width: number;
	height: number;
	lines: string[];
	primaryScrollView?: ScrollView;
	/** Output of every component this frame rendered; pass it to a later frame whose content did not change. */
	renderCache: LayoutRenderCache;
}

export interface ScrollbarGeometry {
	column: number;
	trackTop: number;
	trackHeight: number;
	thumbTop: number;
	thumbHeight: number;
	maxScrollTop: number;
}

export interface ScrollbarPaint {
	readonly column: number;
	readonly firstRow: number;
	readonly endRow: number;
	readonly thumbTop: number;
	readonly thumbEnd: number;
	readonly thumb: string;
	readonly track: string;
	readonly preserveBackground: boolean;
}

export interface MeasureContext {
	viewport: LayoutViewport;
	renderCache: LayoutRenderCache;
	/** Output of an earlier frame with the same content; entries are copied into `renderCache` when used. */
	reusableOutput: LayoutRenderCache | undefined;
}

interface LayoutContext extends MeasureContext {
	requestRender: () => void;
	primaryScrollView: ScrollView | undefined;
}

interface VStackPlan {
	entries: StackLayoutEntry[];
	heights: number[];
	height: number;
}

interface HStackPlan {
	entries: StackLayoutEntry[];
	widths: number[];
	naturalHeights: number[];
	height: number;
}

function intersect(a: LayoutRect, b: LayoutRect): LayoutRect {
	const x = Math.max(a.x, b.x);
	const y = Math.max(a.y, b.y);
	const right = Math.min(a.x + a.width, b.x + b.width);
	const bottom = Math.min(a.y + a.height, b.y + b.height);
	return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

export function renderCached(context: MeasureContext, component: Component, width: number): readonly string[] {
	const safeWidth = Math.max(1, Math.floor(width));
	let widths = context.renderCache.get(component);
	if (!widths) {
		widths = new Map<number, readonly string[]>();
		context.renderCache.set(component, widths);
	}
	let lines = widths.get(safeWidth);
	if (!lines) {
		lines = context.reusableOutput?.get(component)?.get(safeWidth) ?? component.render(safeWidth);
		widths.set(safeWidth, lines);
	}
	return lines;
}

export function cursorLineOffset(lines: readonly string[], height: number): number {
	if (lines.length <= height || height <= 0) return 0;
	const cursorLine = lines.findIndex((line) => line.includes(CURSOR_MARKER));
	return cursorLine >= height ? cursorLine - height + 1 : 0;
}

export function measureHeight(context: MeasureContext, component: Component, width: number): number {
	const safeWidth = Math.max(1, Math.floor(width));
	const node = getLayoutNode(component);
	if (node?.type === "box") {
		const innerWidth = Math.max(1, safeWidth - node.insets.left - node.insets.right);
		let childrenHeight = 0;
		for (const child of node.children) {
			childrenHeight += measureHeight(context, child, innerWidth);
		}
		if (
			childrenHeight === 0 &&
			node.insets.top === 0 &&
			node.insets.bottom === 0
		) {
			return 0;
		}
		return node.insets.top + childrenHeight + node.insets.bottom;
	}
	return renderCached(context, component, safeWidth).length;
}

export function measureWidth(context: MeasureContext, component: Component, width: number): number {
	return renderCached(context, component, width).reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
}

function planVStack(
	context: MeasureContext,
	node: StackLayoutNode,
	width: number,
	height: number | undefined,
): VStackPlan {
	const entries = visibleStackEntries(node.entries, context.viewport);
	const intrinsicHeights = entries.map((entry) =>
		typeof entry.basis === "number" ? entry.basis : measureHeight(context, entry.component, width),
	);
	const heights = allocateStackSizes(entries, intrinsicHeights, height, node.gap);
	const naturalHeight = heights.reduce((sum, size) => sum + size, 0) + Math.max(0, entries.length - 1) * node.gap;
	return { entries, heights, height: height === undefined ? naturalHeight : Math.max(0, Math.floor(height)) };
}

function planHStack(
	context: MeasureContext,
	node: StackLayoutNode,
	width: number,
	height: number | undefined,
): HStackPlan {
	const entries = visibleStackEntries(node.entries, context.viewport);
	const intrinsicWidths = entries.map((entry) =>
		typeof entry.basis === "number" ? entry.basis : measureWidth(context, entry.component, width),
	);
	const widths = allocateStackSizes(entries, intrinsicWidths, width, node.gap);
	const naturalHeights = entries.map((entry, index) =>
		measureHeight(context, entry.component, Math.max(1, widths[index]!)),
	);
	const tallest = naturalHeights.reduce((max, childHeight) => Math.max(max, childHeight), 0);
	return { entries, widths, naturalHeights, height: height === undefined ? tallest : Math.max(0, height) };
}

export function naturalLayoutHeight(context: MeasureContext, component: Component, width: number): number {
	const safeWidth = Math.max(1, Math.floor(width));
	const node = getLayoutNode(component);
	if (!node) return renderCached(context, component, safeWidth).length;
	switch (node.type) {
		case "box":
			return measureHeight(context, component, safeWidth);
		case "scroll":
			return naturalLayoutHeight(context, node.component, node.state.getContentWidth(safeWidth));
		case "vstack":
			return planVStack(context, node, safeWidth, undefined).height;
		case "hstack":
			return planHStack(context, node, safeWidth, undefined).height;
	}
}

function withParent(box: LayoutBox, parent: LayoutBox): LayoutBox {
	box.parent = parent;
	return box;
}

function translateBox(box: LayoutBox, deltaY: number): void {
	box.rect.y += deltaY;
	for (const child of box.children) translateBox(child, deltaY);
}

function updateClips(box: LayoutBox, parentClip: LayoutRect): void {
	box.clip = intersect(parentClip, box.rect);
	for (const child of box.children) updateClips(child, box.clip);
}

function layoutComponent(
	context: LayoutContext,
	component: Component,
	x: number,
	y: number,
	width: number,
	height: number | undefined,
	clip: LayoutRect,
): LayoutBox {
	const safeWidth = Math.max(1, Math.floor(width));
	const node = getLayoutNode(component);
	if (!node) {
		const lines = renderCached(context, component, safeWidth);
		const allocatedHeight = height === undefined ? lines.length : Math.max(0, Math.floor(height));
		const lineOffset = cursorLineOffset(lines, allocatedHeight);
		return {
			component,
			rect: { x, y, width: safeWidth, height: allocatedHeight },
			clip: intersect(clip, { x, y, width: safeWidth, height: allocatedHeight }),
			children: [],
			lines,
			lineOffset,
			layer: 0,
		};
	}

	if (node.type === "box") {
		const innerRenderWidth = Math.max(1, safeWidth - node.insets.left - node.insets.right);
		const naturalHeight =
			height === undefined
				? measureHeight(context, component, safeWidth)
				: 0;
		const allocatedHeight = height === undefined ? naturalHeight : Math.max(0, Math.floor(height));
		const rect = { x, y, width: safeWidth, height: allocatedHeight };
		const boxClip = intersect(clip, rect);
		const innerWidth = Math.max(0, safeWidth - node.insets.left - node.insets.right);
		const innerHeight = Math.max(0, allocatedHeight - node.insets.top - node.insets.bottom);
		const innerRect = {
			x: x + node.insets.left,
			y: y + node.insets.top,
			width: innerWidth,
			height: innerHeight,
		};
		const innerClip = intersect(boxClip, innerRect);
		const box: LayoutBox = {
			component,
			rect,
			clip: boxClip,
			children: [],
			paintFrame: node.paintFrame,
			layer: 0,
		};
		if (innerWidth <= 0 || (height !== undefined && innerHeight <= 0)) {
			return box;
		}
		if (node.children.length === 1) {
			const childHeight = height === undefined ? undefined : innerHeight;
			box.children.push(
				withParent(
					layoutComponent(context, node.children[0]!, innerRect.x, innerRect.y, innerRenderWidth, childHeight, innerClip),
					box,
				),
			);
		} else {
			let childY = innerRect.y;
			for (const child of node.children) {
				const childBox = layoutComponent(context, child, innerRect.x, childY, innerRenderWidth, undefined, innerClip);
				box.children.push(withParent(childBox, box));
				childY += childBox.rect.height;
			}
		}
		return box;
	}

	if (node.type === "scroll") {
		const previousScrollTop = node.state.scrollTop;
		const contentWidth = node.state.getContentWidth(safeWidth);
		const childBox = layoutComponent(
			context,
			node.component,
			x,
			y - previousScrollTop,
			contentWidth,
			undefined,
			clip,
		);
		const contentHeight = childBox.rect.height;
		const viewportHeight = height === undefined ? contentHeight : Math.max(0, Math.floor(height));
		node.state.updateLayout(contentHeight, viewportHeight, context.requestRender);
		translateBox(childBox, previousScrollTop - node.state.scrollTop);
		const scrollView = node.state as ScrollView;
		if (node.state.primary || !context.primaryScrollView) context.primaryScrollView = scrollView;
		const rect = { x, y, width: safeWidth, height: viewportHeight };
		const childClip = intersect(clip, rect);
		const contentLines = renderCached(context, node.component, contentWidth);
		const box: LayoutBox = {
			component,
			rect,
			clip: childClip,
			children: [childBox],
			scrollView,
			scrollContentLines: () => contentLines,
			layer: 0,
		};
		childBox.parent = box;
		updateClips(childBox, childClip);
		return box;
	}

	if (node.type === "vstack") {
		const { entries, heights, height: allocatedHeight } = planVStack(context, node, safeWidth, height);
		const rect = { x, y, width: safeWidth, height: allocatedHeight };
		const box: LayoutBox = {
			component,
			rect,
			clip: intersect(clip, rect),
			children: [],
			layer: 0,
		};
		let childY = y;
		for (let index = 0; index < entries.length; index++) {
			box.children.push(
				withParent(
					layoutComponent(context, entries[index]!.component, x, childY, safeWidth, heights[index]!, box.clip),
					box,
				),
			);
			childY += heights[index]! + node.gap;
		}
		return box;
	}

	const { entries, widths, naturalHeights, height: allocatedHeight } = planHStack(context, node, safeWidth, height);
	const rect = { x, y, width: safeWidth, height: allocatedHeight };
	const box: LayoutBox = {
		component,
		rect,
		clip: intersect(clip, rect),
		children: [],
		layer: 0,
	};
	let childX = x;
	for (let index = 0; index < entries.length; index++) {
		const naturalChildHeight = naturalHeights[index]!;
		const childHeight = node.align === "stretch" ? allocatedHeight : Math.min(allocatedHeight, naturalChildHeight);
		let childY = y;
		if (node.align === "center") childY += Math.floor((allocatedHeight - childHeight) / 2);
		else if (node.align === "end") childY += allocatedHeight - childHeight;
		const childWidth = widths[index]!;
		if (childWidth === 0) {
			box.children.push({
				component: entries[index]!.component,
				rect: { x: childX, y: childY, width: 0, height: childHeight },
				clip: { x: childX, y: childY, width: 0, height: 0 },
				children: [],
				parent: box,
				layer: 0,
			});
		} else {
			box.children.push(
				withParent(
					layoutComponent(context, entries[index]!.component, childX, childY, childWidth, childHeight, box.clip),
					box,
				),
			);
		}
		childX += childWidth + node.gap;
	}
	return box;
}

function replaceScrollbarCell(
	line: string,
	column: number,
	totalWidth: number,
	replacement: string,
	preserveTargetBackground: boolean,
): string {
	if (isImageLine(line)) return line;

	const graphemeRange = getGraphemeCellRange(line, column);
	const start = graphemeRange?.start ?? column;
	const end = graphemeRange?.end ?? column + 1;
	const before = sliceByColumn(line, 0, start, true);
	const target = sliceByColumn(line, start, end - start, true);
	const after = sliceByColumn(line, end, Math.max(0, totalWidth - end), true);

	let targetPrefix = "";
	let targetIndex = 0;
	while (targetIndex < target.length) {
		const ansi = extractAnsiCode(target, targetIndex);
		if (!ansi) break;
		targetPrefix += ansi.code;
		targetIndex += ansi.length;
	}
	const beforePadding = " ".repeat(Math.max(0, start - visibleWidth(before)));
	const cellPaddingBefore = " ".repeat(Math.max(0, column - start));
	const cellPaddingAfter = " ".repeat(Math.max(0, end - column - 1));
	const targetStyle = `\x1b[0m\x1b]8;;\x07${preserveTargetBackground ? getActiveBackgroundAnsi(targetPrefix) : ""}`;
	return `${before}${beforePadding}${targetStyle}${cellPaddingBefore}${replacement}${cellPaddingAfter}${after}`;
}

export function getScrollbarGeometry(box: LayoutBox, includeHiddenAuto = false): ScrollbarGeometry | undefined {
	if (!box.scrollView || box.rect.width <= 0 || box.rect.height <= 0) return undefined;

	// scrollContentLines comes last, because it can render the whole content.
	const contentHeight = box.children[0]?.rect.height ?? box.scrollContentLines?.().length ?? 0;
	const trackHeight = box.rect.height;
	const canRevealHiddenAuto = includeHiddenAuto && box.scrollView.scrollbar === "auto" && contentHeight > trackHeight;
	if (!box.scrollView.isScrollbarVisible && !canRevealHiddenAuto) return undefined;

	const minThumbHeight = Math.min(2, trackHeight);
	const thumbHeight = Math.max(
		minThumbHeight,
		Math.min(trackHeight, Math.round((trackHeight * trackHeight) / contentHeight)),
	);
	const maxScrollTop = Math.max(0, contentHeight - trackHeight);
	const maxThumbTop = trackHeight - thumbHeight;
	const thumbOffset = maxScrollTop === 0 ? 0 : Math.round((box.scrollView.scrollTop / maxScrollTop) * maxThumbTop);
	const column = box.rect.x + box.rect.width - 1;
	if (column < box.clip.x || column >= box.clip.x + box.clip.width) return undefined;

	return {
		column,
		trackTop: box.rect.y,
		trackHeight,
		thumbTop: box.rect.y + thumbOffset,
		thumbHeight,
		maxScrollTop,
	};
}

export function getScrollbarPaint(box: LayoutBox, screenHeight: number): ScrollbarPaint | undefined {
	const geometry = getScrollbarGeometry(box);
	if (!geometry || !box.scrollView) return undefined;
	const { scrollView } = box;
	return {
		column: geometry.column,
		firstRow: Math.max(geometry.trackTop, box.clip.y, 0),
		endRow: Math.min(geometry.trackTop + geometry.trackHeight, box.clip.y + box.clip.height, screenHeight),
		thumbTop: geometry.thumbTop,
		thumbEnd: geometry.thumbTop + geometry.thumbHeight,
		thumb: scrollView.scrollbarThumbStyle(scrollView.isScrollbarActive ? "█" : "┃"),
		track: scrollView.scrollbarTrackStyle("│"),
		preserveBackground: scrollView.scrollbar !== "always",
	};
}

export function scrollbarGlyph(paint: ScrollbarPaint, row: number): string {
	return row >= paint.thumbTop && row < paint.thumbEnd ? paint.thumb : paint.track;
}

export function paintScrollbarCell(paint: ScrollbarPaint, line: string, row: number, totalWidth: number): string {
	return replaceScrollbarCell(line, paint.column, totalWidth, scrollbarGlyph(paint, row), paint.preserveBackground);
}

function paintScrollbar(box: LayoutBox, screen: string[], totalWidth: number): void {
	const paint = getScrollbarPaint(box, screen.length);
	if (!paint) return;
	for (let row = paint.firstRow; row < paint.endRow; row++) {
		screen[row] = paintScrollbarCell(paint, screen[row] ?? "", row, totalWidth);
	}
}

export function paintBox(box: LayoutBox, screen: string[], totalWidth: number): void {
	paintTree(box, screen, totalWidth, false);
}

function paintTree(box: LayoutBox, screen: string[], totalWidth: number, scrollbars: boolean): void {
	if (box.lines && box.clip.width > 0 && box.clip.height > 0) {
		const offset = box.lineOffset ?? 0;
		const firstRow = Math.max(box.rect.y, box.clip.y, 0);
		const lastRow = Math.min(box.rect.y + box.rect.height, box.clip.y + box.clip.height, screen.length);
		for (let row = firstRow; row < lastRow; row++) {
			const sourceLine = box.lines[offset + row - box.rect.y];
			if (sourceLine === undefined) continue;
			let line = sourceLine.replace(OSC133_ZONE_PREFIX, "");
			const imageMetadata = getKittyImageMetadata(line);
			if (imageMetadata) {
				const clipBottom = Math.min(screen.length, box.clip.y + box.clip.height);
				const visibleRows = Math.min(imageMetadata.rows, clipBottom - row);
				if (visibleRows < imageMetadata.rows) line = cropKittyImageLine(line, 0, visibleRows);
			}
			// Fast path: a full-width box painting onto an untouched row can use the
			// source line reference directly. Compositing here would rebuild the row
			// string through ANSI/grapheme segmentation every frame; padding is
			// unnecessary because rows are written with erase-line and the final
			// width clamp still truncates over-wide lines.
			if (box.rect.x === 0 && box.rect.width >= totalWidth && (isImageLine(line) || !screen[row])) {
				screen[row] = line;
			} else {
				screen[row] = compositeTuiLine(screen[row] ?? "", line, box.rect.x, box.rect.width, totalWidth);
			}
		}
	}
	for (const child of box.children) paintTree(child, screen, totalWidth, scrollbars);

	if (box.scrollView && box.scrollView.scrollTop > 0 && box.rect.height > 0 && getMaxKittyImageRows() > 0) {
		// Find the nearest image line above the viewport. Placeholder rows below an
		// image line may contain padding, borders, or side-by-side text, so the search
		// is bounded by the tallest registered image instead of by row content.
		const scrollTop = box.scrollView.scrollTop;
		const minRow = Math.max(0, scrollTop - getMaxKittyImageRows());
		const imageLines =
			box.scrollImageLines?.(minRow, scrollTop) ?? imageLinesOf(box.scrollContentLines?.() ?? [], minRow, scrollTop);
		for (let imageRow = scrollTop - 1; imageRow >= minRow; imageRow--) {
			const imageLine = imageLines.get(imageRow);
			if (imageLine === undefined) continue;
			const metadata = getKittyImageMetadata(imageLine);
			if (!metadata) continue;
			const hiddenRows = scrollTop - imageRow;
			if (hiddenRows < metadata.rows) {
				const visibleRows = Math.min(box.rect.height, metadata.rows - hiddenRows);
				const cropped = cropKittyImageLine(imageLine, hiddenRows, visibleRows);
				if (box.rect.x === 0 && box.rect.width >= totalWidth) screen[box.rect.y] = cropped;
			}
			break;
		}
	}

	if (scrollbars) paintScrollbar(box, screen, totalWidth);
	box.paintFrame?.(box.rect, box.clip, screen, totalWidth);
}

export function imageLinesOf(lines: readonly string[], start: number, end: number): Map<number, string> {
	const imageLines = new Map<number, string>();
	for (let row = start; row < Math.min(end, lines.length); row++) {
		const line = lines[row]!;
		if (isImageLine(line)) imageLines.set(row, line);
	}
	return imageLines;
}

/**
 * Lay out and paint one frame.
 *
 * `reusableOutput` is an earlier frame's `renderCache`; its output is used instead of calling
 * `render()`. Pass it only when no component changed since that frame, e.g. when only a scroll
 * position moved: the frame then costs O(viewport) instead of re-rendering the whole scrollable
 * document. Each frame keeps only the output it used, so reuse never accumulates across frames.
 */
export function renderLayoutFrame(
	root: Component,
	width: number,
	height: number,
	requestRender: () => void,
	reusableOutput?: LayoutRenderCache,
): LayoutFrame {
	const safeWidth = Math.max(1, Math.floor(width));
	const safeHeight = Math.max(1, Math.floor(height));
	const renderCache: LayoutRenderCache = new Map();
	const context: LayoutContext = {
		viewport: { width: safeWidth, height: safeHeight },
		renderCache,
		reusableOutput,
		requestRender,
		primaryScrollView: undefined,
	};
	const rootBox = layoutComponent(context, root, 0, 0, safeWidth, safeHeight, {
		x: 0,
		y: 0,
		width: safeWidth,
		height: safeHeight,
	});
	const lines = Array.from({ length: safeHeight }, () => "");
	paintTree(rootBox, lines, safeWidth, true);
	return {
		root: rootBox,
		width: safeWidth,
		height: safeHeight,
		lines,
		...(context.primaryScrollView === undefined ? {} : { primaryScrollView: context.primaryScrollView }),
		renderCache,
	};
}

function containsPoint(rect: LayoutRect, x: number, y: number): boolean {
	return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

/** Return the visual hit path from the deepest component to the layout root. */
export function getLayoutBoxesAt(frame: LayoutFrame, x: number, y: number): LayoutBox[] {
	const result: Array<{ box: LayoutBox; depth: number }> = [];
	const visit = (box: LayoutBox, depth: number): void => {
		if (!containsPoint(box.clip, x, y)) return;
		result.push({ box, depth });
		for (const child of box.children) visit(child, depth + 1);
	};
	visit(frame.root, 0);
	result.sort((a, b) => b.box.layer - a.box.layer || b.depth - a.depth);
	return result.map(({ box }) => box);
}

export function getScrollViewBox(frame: LayoutFrame, scrollView: ScrollView): LayoutBox | undefined {
	const visit = (box: LayoutBox): LayoutBox | undefined => {
		if (box.scrollView === scrollView) return box;
		for (const child of box.children) {
			const match = visit(child);
			if (match) return match;
		}
		return undefined;
	};
	return visit(frame.root);
}

export function getScrollViewsAt(frame: LayoutFrame, x: number, y: number): ScrollView[] {
	const result: Array<{ scrollView: ScrollView; depth: number }> = [];
	const visit = (box: LayoutBox, depth: number): void => {
		if (!containsPoint(box.clip, x, y)) return;
		if (box.scrollView && containsPoint(box.rect, x, y)) result.push({ scrollView: box.scrollView, depth });
		const singleChild = box.paintFrame && box.children.length === 1 ? box.children[0] : undefined;
		if (
			singleChild?.scrollView &&
			containsPoint(box.rect, x, y) &&
			!containsPoint(singleChild.clip, x, y)
		) {
			result.push({ scrollView: singleChild.scrollView, depth: depth + 1 });
		}
		for (const child of box.children) visit(child, depth + 1);
	};
	visit(frame.root, 0);
	result.sort((a, b) => b.depth - a.depth);
	return result.map((entry) => entry.scrollView);
}
