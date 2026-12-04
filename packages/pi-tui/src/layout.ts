import type { ScrollView } from "./components/scroll-view.ts";
import { allocateStackSizes, visibleStackEntries } from "./components/stack.ts";
import { type BoxLayoutRect, getLayoutNode } from "./layout-node.ts";
import { cropKittyImageLine, getKittyImageMetadata, getMaxKittyImageRows, isImageLine } from "./terminal-image.ts";
import { type Component, Container, CURSOR_MARKER, compositeTuiLine } from "./tui.ts";
import {
	extractAnsiCode,
	getActiveBackgroundAnsi,
	getGraphemeCellRange,
	sliceByColumn,
	visibleWidth,
} from "./utils.ts";

const OSC133_ZONE_PREFIX = /^(?:\x1b\]133;[ABC](?:\x07|\x1b\\))+/;

/** Maximum component-tree layout depth; subtrees beyond this are skipped so that
 * programmatically nested components cannot overflow the JS stack. */
const MAX_LAYOUT_DEPTH = 512;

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
	scrollContentLines?: readonly string[];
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
	/** Components that can answer a pointer, layer/deepest first. Built once per frame. */
	pointerBoxes: readonly LayoutBox[];
	/** Boxes backed by a scroll view, deepest first. Built once per frame. */
	scrollBoxes: readonly LayoutBox[];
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

interface LayoutContext {
	viewport: { width: number; height: number };
	renderCache: LayoutRenderCache;
	/** Output of an earlier frame with the same content; entries are copied into `renderCache` when used. */
	reusableOutput: LayoutRenderCache | undefined;
	requestRender: () => void;
	primaryScrollView: ScrollView | undefined;
}

function intersect(a: LayoutRect, b: LayoutRect): LayoutRect {
	const x = Math.max(a.x, b.x);
	const y = Math.max(a.y, b.y);
	const right = Math.min(a.x + a.width, b.x + b.width);
	const bottom = Math.min(a.y + a.height, b.y + b.height);
	return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

function renderCached(context: LayoutContext, component: Component, width: number): readonly string[] {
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

function measureHeight(context: LayoutContext, component: Component, width: number, depth = 0): number {
	if (depth > MAX_LAYOUT_DEPTH) return 0;
	const safeWidth = Math.max(1, Math.floor(width));
	const node = getLayoutNode(component);
	if (node?.type === "box") {
		const innerWidth = Math.max(1, safeWidth - node.insets.left - node.insets.right);
		let childrenHeight = 0;
		for (const child of node.children) {
			childrenHeight += measureHeight(context, child, innerWidth, depth + 1);
		}
		if (childrenHeight === 0 && node.insets.top === 0 && node.insets.bottom === 0) {
			return 0;
		}
		return node.insets.top + childrenHeight + node.insets.bottom;
	}
	return renderCached(context, component, safeWidth).length;
}

function measureWidth(context: LayoutContext, component: Component, width: number): number {
	return renderCached(context, component, width).reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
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
	depth = 0,
): LayoutBox {
	const safeWidth = Math.max(1, Math.floor(width));
	if (depth > MAX_LAYOUT_DEPTH) {
		// Deep-subtree guard: skip layout for components nested beyond the cap so
		// pathological component trees cannot overflow the stack; the frame simply
		// paints nothing for this subtree.
		return {
			component,
			rect: { x, y, width: safeWidth, height: 0 },
			clip: intersect(clip, { x, y, width: safeWidth, height: 0 }),
			children: [],
			layer: 0,
		};
	}
	const node = getLayoutNode(component);
	if (!node) {
		const lines = renderCached(context, component, safeWidth);
		const allocatedHeight = height === undefined ? lines.length : Math.max(0, Math.floor(height));
		let lineOffset = 0;
		if (lines.length > allocatedHeight && allocatedHeight > 0) {
			const cursorLine = lines.findIndex((line) => line.includes(CURSOR_MARKER));
			if (cursorLine >= allocatedHeight) lineOffset = cursorLine - allocatedHeight + 1;
		}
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
		const naturalHeight = height === undefined ? measureHeight(context, component, safeWidth) : 0;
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
					layoutComponent(
						context,
						node.children[0]!,
						innerRect.x,
						innerRect.y,
						innerRenderWidth,
						childHeight,
						innerClip,
						depth + 1,
					),
					box,
				),
			);
		} else {
			let childY = innerRect.y;
			for (const child of node.children) {
				const childBox = layoutComponent(
					context,
					child,
					innerRect.x,
					childY,
					innerRenderWidth,
					undefined,
					innerClip,
					depth + 1,
				);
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
			depth + 1,
		);
		const contentHeight = childBox.rect.height;
		const viewportHeight = height === undefined ? contentHeight : Math.max(0, Math.floor(height));
		node.state.updateLayout(contentHeight, viewportHeight, context.requestRender);
		translateBox(childBox, previousScrollTop - node.state.scrollTop);
		const scrollView = node.state as ScrollView;
		if (node.state.primary || !context.primaryScrollView) context.primaryScrollView = scrollView;
		const rect = { x, y, width: safeWidth, height: viewportHeight };
		const childClip = intersect(clip, rect);
		const box: LayoutBox = {
			component,
			rect,
			clip: childClip,
			children: [childBox],
			scrollView,
			scrollContentLines: renderCached(context, node.component, contentWidth),
			layer: 0,
		};
		childBox.parent = box;
		updateClips(childBox, childClip);
		return box;
	}

	const entries = visibleStackEntries(node.entries, context.viewport);
	const gapTotal = Math.max(0, entries.length - 1) * node.gap;
	if (node.type === "vstack") {
		const intrinsicHeights = entries.map((entry) =>
			typeof entry.basis === "number" ? entry.basis : measureHeight(context, entry.component, safeWidth),
		);
		const sizes = allocateStackSizes(entries, intrinsicHeights, height, node.gap);
		const naturalHeight = sizes.reduce((sum, size) => sum + size, 0) + gapTotal;
		const allocatedHeight = height === undefined ? naturalHeight : Math.max(0, Math.floor(height));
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
					layoutComponent(context, entries[index]!.component, x, childY, safeWidth, sizes[index]!, box.clip, depth + 1),
					box,
				),
			);
			childY += sizes[index]! + node.gap;
		}
		return box;
	}

	const intrinsicWidths = entries.map((entry) =>
		typeof entry.basis === "number" ? entry.basis : measureWidth(context, entry.component, safeWidth),
	);
	const widths = allocateStackSizes(entries, intrinsicWidths, safeWidth, node.gap);
	const intrinsicHeights = entries.map((entry, index) =>
		measureHeight(context, entry.component, Math.max(1, widths[index]!)),
	);
	const allocatedHeight =
		height === undefined
			? intrinsicHeights.reduce((max, childHeight) => Math.max(max, childHeight), 0)
			: Math.max(0, height);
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
		const naturalChildHeight = intrinsicHeights[index]!;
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
					layoutComponent(
						context,
						entries[index]!.component,
						childX,
						childY,
						childWidth,
						childHeight,
						box.clip,
						depth + 1,
					),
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

	const contentHeight = box.children[0]?.rect.height ?? box.scrollContentLines?.length ?? 0;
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

function paintScrollbar(box: LayoutBox, screen: string[], totalWidth: number): void {
	const geometry = getScrollbarGeometry(box);
	if (!geometry || !box.scrollView) return;

	for (let offset = 0; offset < geometry.trackHeight; offset++) {
		const row = geometry.trackTop + offset;
		if (row < box.clip.y || row >= box.clip.y + box.clip.height || row < 0 || row >= screen.length) continue;
		const isThumb = row >= geometry.thumbTop && row < geometry.thumbTop + geometry.thumbHeight;
		const replacement = isThumb
			? box.scrollView.scrollbarThumbStyle(box.scrollView.isScrollbarActive ? "█" : "┃")
			: box.scrollView.scrollbarTrackStyle("│");
		screen[row] = replaceScrollbarCell(
			screen[row] ?? "",
			geometry.column,
			totalWidth,
			replacement,
			box.scrollView.scrollbar !== "always",
		);
	}
}

function paintBox(box: LayoutBox, screen: string[], totalWidth: number): void {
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
	for (const child of box.children) paintBox(child, screen, totalWidth);

	if (box.scrollView && box.scrollContentLines && box.scrollView.scrollTop > 0 && box.rect.height > 0) {
		// Find the nearest image line above the viewport. Placeholder rows below an
		// image line may contain padding, borders, or side-by-side text, so the search
		// is bounded by the tallest registered image instead of by row content.
		const scrollTop = box.scrollView.scrollTop;
		const minRow = Math.max(0, scrollTop - getMaxKittyImageRows());
		for (let imageRow = scrollTop - 1; imageRow >= minRow; imageRow--) {
			const imageLine = box.scrollContentLines[imageRow] ?? "";
			if (!isImageLine(imageLine)) continue;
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

	paintScrollbar(box, screen, totalWidth);
	box.paintFrame?.(box.rect, box.clip, screen, totalWidth);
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
	paintBox(rootBox, lines, safeWidth);
	// Pointer targets and scroll views are collected once while the frame is
	// built. A motion event then filters a short pre-sorted list instead of
	// walking the whole component tree twice and sorting on every event.
	const { pointerBoxes, scrollBoxes } = collectPointerIndex(rootBox);
	return {
		root: rootBox,
		width: safeWidth,
		height: safeHeight,
		lines,
		pointerBoxes,
		scrollBoxes,
		...(context.primaryScrollView === undefined ? {} : { primaryScrollView: context.primaryScrollView }),
		renderCache,
	};
}

/** A box answers the pointer only when it owns a mouse handler. Containers
 * using the default `Container.handleMouse` are pure pass-through and the
 * dispatcher skips them, so they never enter the index. */
export function isPointerTarget(component: Component): boolean {
	if (component.handleMouse === undefined) return false;
	const node = getLayoutNode(component);
	if (node?.type === "box" && node.skipLayoutMouseDispatch) return false;
	return !(node && component.handleMouse === Container.prototype.handleMouse);
}

function collectPointerIndex(root: LayoutBox): {
	pointerBoxes: LayoutBox[];
	scrollBoxes: LayoutBox[];
} {
	const pointers: Array<{ box: LayoutBox; depth: number }> = [];
	const scrolls: Array<{ box: LayoutBox; depth: number }> = [];
	const visit = (box: LayoutBox, depth: number): void => {
		if (isPointerTarget(box.component)) pointers.push({ box, depth });
		if (box.scrollView !== undefined) scrolls.push({ box, depth });
		for (const child of box.children) visit(child, depth + 1);
	};
	visit(root, 0);
	pointers.sort((a, b) => b.box.layer - a.box.layer || b.depth - a.depth);
	scrolls.sort((a, b) => b.depth - a.depth);
	return {
		pointerBoxes: pointers.map(({ box }) => box),
		scrollBoxes: scrolls.map(({ box }) => box),
	};
}

function containsPoint(rect: LayoutRect, x: number, y: number): boolean {
	return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

/** Return the visual hit path from the deepest target to the layout root. */
export function getLayoutBoxesAt(frame: LayoutFrame, x: number, y: number): LayoutBox[] {
	return frame.pointerBoxes.filter((box) => containsPoint(box.clip, x, y));
}

export function getScrollViewBox(frame: LayoutFrame, scrollView: ScrollView): LayoutBox | undefined {
	return frame.scrollBoxes.find((box) => box.scrollView === scrollView);
}

export function getScrollViewsAt(frame: LayoutFrame, x: number, y: number): ScrollView[] {
	const result: ScrollView[] = [];
	for (const box of frame.scrollBoxes) {
		if (box.scrollView === undefined) continue;
		if (containsPoint(box.clip, x, y) && containsPoint(box.rect, x, y)) {
			result.push(box.scrollView);
			continue;
		}
		const parent = box.parent;
		if (
			parent?.paintFrame &&
			parent.children.length === 1 &&
			containsPoint(parent.rect, x, y)
		) {
			result.push(box.scrollView);
		}
	}
	return result;
}
