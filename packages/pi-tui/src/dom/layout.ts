import { allocateStackSizes, type StackSizing } from "../components/stack.ts";
import type { TuiDocument } from "./document.ts";
import {
	Box,
	type BoxStyle,
	CellCanvas,
	type Element,
	EMPTY_RECT,
	hooksSymbol,
	layoutSymbol,
	type Rect,
	ScrollView,
} from "./element.ts";

interface Padding {
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
	readonly left: number;
}

interface ColumnPlan {
	readonly heights: number[];
	readonly height: number;
}

interface RowPlan {
	readonly widths: number[];
	readonly naturalHeights: number[];
	readonly height: number;
}

function intersect(a: Rect, b: Rect): Rect {
	const x = Math.max(a.x, b.x);
	const y = Math.max(a.y, b.y);
	const right = Math.min(a.x + a.width, b.x + b.width);
	const bottom = Math.min(a.y + a.height, b.y + b.height);
	return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

export function layoutDocument(document: TuiDocument, columns: number, rows: number): void {
	const { root } = document;
	if (root.hidden) {
		clearLayout(root);
		return;
	}
	const viewport = { x: 0, y: 0, width: columns, height: rows };
	placeElement(root, viewport, viewport);
}

function paddingOf(style: BoxStyle): Padding {
	return {
		top: style.paddingTop ?? 0,
		right: style.paddingRight ?? 0,
		bottom: style.paddingBottom ?? 0,
		left: style.paddingLeft ?? 0,
	};
}

function innerWidth(box: Box, width: number): number {
	const padding = paddingOf(box[layoutSymbol].style);
	const contentWidth = box instanceof ScrollView ? box[hooksSymbol].contentWidth(width) : width;
	return contentWidth - padding.left - padding.right;
}

function visibleChildren(box: Box): Element[] {
	return box[layoutSymbol].children.filter((child) => !child.hidden);
}

function allocateMainAxis(
	children: readonly Element[],
	direction: "row" | "column",
	available: number | undefined,
	gap: number,
	measure: (child: Element) => number,
): number[] {
	const bases = children.map((child) => {
		const { sizing, style } = child[layoutSymbol];
		const basis = sizing ? sizing.basis : style.flexBasis;
		return typeof basis === "number" ? basis : measure(child);
	});
	const items: StackSizing[] = children.map((child) => {
		const { sizing, style } = child[layoutSymbol];
		return sizing ?? {
			basis: style.flexBasis,
			grow: style.flexGrow,
			shrink: style.flexShrink,
			minSize: direction === "row" ? style.minWidth : style.minHeight,
			maxSize: direction === "row" ? style.maxWidth : style.maxHeight,
		};
	});
	return allocateStackSizes(items, bases, available, gap);
}

function extent(sizes: readonly number[], gap: number): number {
	return sizes.reduce((sum, size) => sum + size, 0) + Math.max(0, sizes.length - 1) * gap;
}

function planColumn(style: BoxStyle, children: readonly Element[], width: number, height?: number): ColumnPlan {
	const gap = style.gap ?? 0;
	const heights = allocateMainAxis(children, "column", height, gap, (child) => naturalHeight(child, width));
	return { heights, height: height ?? extent(heights, gap) };
}

function planRow(style: BoxStyle, children: readonly Element[], width: number, height?: number): RowPlan {
	const widths = allocateMainAxis(children, "row", width, style.gap ?? 0, (child) => intrinsicWidth(child, width));
	const naturalHeights = children.map((child, index) => naturalHeight(child, Math.max(1, widths[index]!)));
	const tallest = naturalHeights.reduce((max, size, index) => (widths[index]! > 0 ? Math.max(max, size) : max), 0);
	return { widths, naturalHeights, height: height ?? tallest };
}

function flowHeight(child: Element, width: number): number {
	const [height = 0] = allocateMainAxis([child], "column", undefined, 0, (item) => naturalHeight(item, width));
	return height;
}

function naturalHeight(element: Element, width: number): number {
	if (element instanceof CellCanvas) return element[hooksSymbol].measureHeight(Math.max(1, width));
	if (!(element instanceof Box)) return 0;
	const measureHeight = element[hooksSymbol]?.naturalHeight;
	if (measureHeight) return measureHeight(width);
	const { style } = element[layoutSymbol];
	const padding = paddingOf(style);
	const children = visibleChildren(element);
	const childWidth = Math.max(1, innerWidth(element, width));
	const plan =
		style.flexDirection === "row" ? planRow(style, children, childWidth) : planColumn(style, children, childWidth);
	return padding.top + plan.height + padding.bottom;
}

function intrinsicWidth(element: Element, width: number): number {
	if (element instanceof CellCanvas) return element[hooksSymbol].measureWidth(width);
	if (!(element instanceof Box)) return 0;
	const measureWidth = element[hooksSymbol]?.intrinsicWidth;
	if (measureWidth) return measureWidth(width);
	const { style } = element[layoutSymbol];
	const children = visibleChildren(element);
	const inner = innerWidth(element, width);
	const measure = (child: Element): number => intrinsicWidth(child, Math.max(1, inner));
	const gap = style.gap ?? 0;
	const used =
		style.flexDirection === "row"
			? extent(allocateMainAxis(children, "row", undefined, gap, measure), gap)
			: children.reduce((max, child) => Math.max(max, measure(child)), 0);
	return width - inner + used;
}

function clearLayout(element: Element): void {
	const node = element[layoutSymbol];
	node.rect = EMPTY_RECT;
	node.clip = EMPTY_RECT;
	for (const child of node.children) clearLayout(child);
}

function placeElement(element: Element, rect: Rect, parentClip: Rect): void {
	const node = element[layoutSymbol];
	node.rect = rect;
	node.clip = intersect(parentClip, rect);
	if (element instanceof CellCanvas) {
		element[hooksSymbol].beforeLayout?.(rect);
	} else if (element instanceof Box) {
		element[hooksSymbol]?.beforeLayout?.(rect);
		placeContent(element);
	}
}

function contentClip(box: Box): Rect {
	const node = box[layoutSymbol];
	if (box[hooksSymbol]?.clipsAtRect?.()) return node.clip;
	const { rect } = node;
	const padding = paddingOf(node.style);
	return intersect(node.clip, {
		x: rect.x + padding.left,
		y: rect.y + padding.top,
		width: rect.width - padding.left - padding.right,
		height: rect.height - padding.top - padding.bottom,
	});
}

function placeContent(box: Box): void {
	const node = box[layoutSymbol];
	const { rect, style } = node;
	const children: Element[] = [];
	for (const child of node.children) {
		if (child.hidden) clearLayout(child);
		else children.push(child);
	}
	const width = innerWidth(box, rect.width);
	if (width <= 0) {
		for (const child of children) clearLayout(child);
		return;
	}
	const padding = paddingOf(style);
	const clip = contentClip(box);
	const x = rect.x + padding.left;
	const y = rect.y + padding.top;
	const inFlow = box[hooksSymbol]?.placesInFlow?.() ?? false;
	if (!(box instanceof ScrollView)) {
		const height = Math.max(0, rect.height - padding.top - padding.bottom);
		placeChildren(style, children, x, y, width, height, clip, inFlow);
		return;
	}
	const scrollTop = box.scrollTop;
	const used = placeChildren(style, children, x, y - scrollTop, width, undefined, clip, inFlow);
	box[hooksSymbol].afterLayout(padding.top + used + padding.bottom, rect.height);
	const deltaY = scrollTop - box.scrollTop;
	if (deltaY !== 0) {
		for (const child of children) translate(child, deltaY, clip);
	}
}

function placeChildren(
	style: BoxStyle,
	children: readonly Element[],
	x: number,
	y: number,
	width: number,
	height: number | undefined,
	clip: Rect,
	inFlow: boolean,
): number {
	const gap = style.gap ?? 0;
	if (inFlow && style.flexDirection !== "row") {
		let childY = y;
		for (const child of children) {
			const childHeight = flowHeight(child, width);
			placeElement(child, { x, y: childY, width, height: childHeight }, clip);
			childY += childHeight + gap;
		}
		return Math.max(0, childY - y - gap);
	}
	if (style.flexDirection === "row") {
		const plan = planRow(style, children, width, height);
		const align = style.alignItems ?? "stretch";
		let childX = x;
		children.forEach((child, index) => {
			const childWidth = plan.widths[index]!;
			const childHeight = align === "stretch" ? plan.height : Math.min(plan.height, plan.naturalHeights[index]!);
			const free = plan.height - childHeight;
			const offset = align === "center" ? Math.floor(free / 2) : align === "end" ? free : 0;
			placeElement(child, { x: childX, y: y + offset, width: childWidth, height: childHeight }, clip);
			childX += childWidth + gap;
		});
		return plan.height;
	}
	const plan = planColumn(style, children, width, height);
	let childY = y;
	children.forEach((child, index) => {
		const childHeight = plan.heights[index]!;
		placeElement(child, { x, y: childY, width, height: childHeight }, clip);
		childY += childHeight + gap;
	});
	return plan.height;
}

function translate(element: Element, deltaY: number, parentClip: Rect): void {
	const node = element[layoutSymbol];
	if (node.rect === EMPTY_RECT) return;
	node.rect = { ...node.rect, y: node.rect.y + deltaY };
	node.clip = intersect(parentClip, node.rect);
	if (!(element instanceof Box)) return;
	const clip = contentClip(element);
	for (const child of node.children) translate(child, deltaY, clip);
}
