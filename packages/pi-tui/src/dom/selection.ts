import {
	type SelectionModel,
	type SelectionRange,
	type SelectionRelease,
	selectionColumns,
	TextSelection,
	topPaddingDelta,
	wordAround,
} from "../alt-screen-selection.ts";
import type { ScrollView as ScrollViewComponent } from "../components/scroll-view.ts";
import type { LayoutFrame } from "../layout.ts";
import { isImageLine } from "../terminal-image.ts";
import { getGraphemeCellRange, sliceByColumn, stripTerminalSequences, visibleWidth } from "../utils.ts";
import { AnsiComponentElement, renderedSymbol } from "./ansi-component-element.ts";
import { CellAttr, type CellBuffer } from "./cell-buffer.ts";
import { Dialog } from "./dialog.ts";
import {
	elementInFlowAt,
	firstVisibleChild,
	forEachVisibleChild,
	MANY_CHILDREN,
	notifyDocumentSelectionChange,
	placeChild,
	pointerTargetAt,
	type TuiDocument,
} from "./document.ts";
import {
	Box,
	type BoxStyle,
	collapseSelectionSymbol,
	type Element,
	EMPTY_RECT,
	hasDisplacedChildren,
	intersect,
	layoutSymbol,
	overflows,
	type Rect,
	removingChildrenSymbol,
	ScrollView,
	selectableWithin,
	type SelectionHolder,
	takeSelection,
} from "./element.ts";
import { childScreenRect, clampedScrollOffset, columnGapOf } from "./layout.ts";
import { scrollViewComponentOf } from "./legacy-bridge.ts";
import { hitTest } from "./pointer.ts";
import {
	inDocumentFrame,
	observesTextBlockSymbol,
	type RowEllipsis,
	rowEllipsis,
	type SelectableText,
	selectableText,
	Span,
	spanAt,
	TextBlock,
	type TextChangeObserver,
	textReplacedSymbol,
	textSweepSymbol,
} from "./text.ts";
import { TextControl } from "./text-control.ts";

export interface TextPoint {
	readonly kind: "text";
	readonly scope: Box;
	readonly leaf: TextBlock;
	readonly offset: number;
	readonly boundary: boolean;
	/** Where the text the point belongs to starts and ends: its grapheme, or for a boundary what is on one side of it. */
	readonly heldStart: number;
	readonly heldEnd: number;
}

export interface RowPoint {
	readonly kind: "row";
	readonly scope: Box;
	readonly leaf: AnsiComponentElement;
	readonly row: number;
	readonly col: number;
	readonly boundary: boolean;
}

export interface EdgePoint {
	readonly kind: "edge";
	readonly scope: Box;
	readonly box: Box;
	readonly after: boolean;
}

export type ElementPoint = TextPoint | RowPoint | EdgePoint;

interface Placed {
	readonly rect: Rect;
	readonly clip: Rect;
	/** The part of the screen absolutely positioned descendants show in; see forEachVisibleChild. */
	readonly bound: Rect;
}

interface RowSegment {
	readonly left: number;
	readonly right: number;
	readonly start: ElementPoint;
	readonly end: ElementPoint;
}

interface LineSpan {
	start: number;
	end: number;
	left: number;
	right: number;
}

interface VisibleLeaf {
	readonly element: Element;
	readonly rect: Rect;
	readonly clip: Rect;
	readonly selectable: boolean;
}

interface Hit extends Placed {
	readonly element: Element;
	readonly selectable: boolean;
}

interface Bounds {
	readonly startPath: readonly number[];
	readonly endPath: readonly number[];
	readonly startCutDepth: number;
	readonly endCutDepth: number;
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function rowsOf(rect: Rect, top: number, bottom: number): Rect {
	const y = Math.max(rect.y, top);
	return { x: rect.x, y, width: rect.width, height: Math.max(0, Math.min(rect.y + rect.height, bottom) - y) };
}

/** The placement, with what shows of it cut to the rows from `top` to `bottom`. */
function rowsIn({ rect, clip, bound }: Placed, top: number, bottom: number): Placed {
	return { rect, clip: rowsOf(clip, top, bottom), bound: rowsOf(bound, top, bottom) };
}

function selectableBy(value: BoxStyle["userSelect"], inherited: boolean): boolean {
	return value === undefined ? inherited : value !== "none";
}

function childSelectable(box: Box, selectable: boolean): boolean {
	return selectableBy(box[layoutSymbol].style.userSelect, selectable);
}

/** Whether the parent placed the element, which it does not for a hidden one or one in the top layer. */
function isPlaced(element: Element): boolean {
	const node = element[layoutSymbol];
	return node.rect !== EMPTY_RECT && node.placedByParent;
}

function isContain(element: Element): element is Box {
	return element instanceof Box && element[layoutSymbol].style.userSelect === "contain";
}

function closestContain(element: Element, base: Box): Box {
	for (let at = element; at !== base; at = at.parentElement!) if (isContain(at)) return at;
	return base;
}

function elementOf(point: ElementPoint): Element {
	return point.kind === "edge" ? point.box : point.leaf;
}

function edgeOf(scope: Box, box: Box, after: boolean): EdgePoint {
	return { kind: "edge", scope, box, after };
}

function edgeToward(anchor: ElementPoint, box: Box): EdgePoint {
	const after =
		anchor.kind === "edge" && anchor.box === box ? anchor.after : (treeOrder(elementOf(anchor), box) ?? 0) > 0;
	return edgeOf(anchor.scope, box, after);
}

function childRect(box: Box, rect: Rect, child: Element): Rect {
	const { left, top } = clampedScrollOffset(box);
	return childScreenRect({ x: rect.x - left, y: rect.y - top }, child[layoutSymbol]);
}

/**
 * The box of the element and the part of it that shows, placed from the page, or from the element of the top layer it
 * is in. Undefined when it is not laid out in the document whose root is `root`.
 */
function placementIn(root: Box, element: Element): Placed | undefined {
	const chain: Element[] = [];
	let base = element;
	while (base !== root && !base[layoutSymbol].topLayer) {
		if (base.parentElement === null) return undefined;
		chain.push(base);
		base = base.parentElement;
	}
	const rect = base[layoutSymbol].rect;
	if (rect === EMPTY_RECT) return undefined;
	const clip = base === root ? rect : intersect(rect, root[layoutSymbol].rect);
	let placed: Placed = { rect, clip, bound: clip };
	let parent: Element = base;
	for (let index = chain.length - 1; index >= 0; index--) {
		const child = chain[index]!;
		if (!(parent instanceof Box) || !isPlaced(child)) return undefined;
		placed = placeChild(parent, placed.rect, placed.clip, placed.bound, child);
		parent = child;
	}
	return placed;
}

function pathTo(scope: Box, leaf: Element): number[] | undefined {
	const path: number[] = [];
	for (let child = leaf; child !== scope; ) {
		const parent = child.parentElement;
		if (!parent) return undefined;
		path.push(parent[layoutSymbol].children.indexOf(child));
		child = parent;
	}
	return path.reverse();
}

function treeOrder(a: Element, b: Element): number | undefined {
	if (a === b) return 0;
	const branches = new Map<Element, Element>();
	for (let child = a, parent = a.parentElement; parent; child = parent, parent = parent.parentElement) {
		branches.set(parent, child);
	}
	for (let child = b, parent = b.parentElement; parent; child = parent, parent = parent.parentElement) {
		const branch = branches.get(parent);
		if (branch === undefined) continue;
		const siblings = parent[layoutSymbol].children;
		return siblings.indexOf(branch) - siblings.indexOf(child);
	}
	return undefined;
}

function selectionBaseAt(document: TuiDocument, x: number, y: number): Box | undefined {
	const hit = hitTest(document, x, y);
	if (!hit?.layer) return document.root;
	return hit.layer instanceof Dialog && !hit.backdrop ? hit.layer : undefined;
}

function overInertContent(document: TuiDocument, x: number, y: number): boolean {
	const hit = hitTest(document, x, y);
	return hit?.backdrop === true && hit.element === document.root;
}

function hrefAround(element: Element): string | undefined {
	for (let at: Element | null = element; at instanceof Span; at = at.parentElement) {
		if (at.href) return at.href;
	}
	return undefined;
}

function commonAncestor(a: Element, b: Element): Box | undefined {
	const ancestors = new Set<Element>();
	for (let at = a.parentElement; at; at = at.parentElement) ancestors.add(at);
	for (let at = b.parentElement; at; at = at.parentElement) {
		if (ancestors.has(at)) return at instanceof Box ? at : undefined;
	}
	return undefined;
}

function isSelectable(ranges: readonly number[], offset: number): boolean {
	let low = 0;
	let high = ranges.length / 2;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (ranges[2 * middle + 1]! <= offset) low = middle + 1;
		else high = middle;
	}
	return 2 * low < ranges.length && ranges[2 * low]! <= offset;
}

function nearestSelectable(ranges: readonly number[], offset: number): number | undefined {
	for (let index = 0; index < ranges.length; index += 2) {
		if (ranges[index + 1]! > offset) return Math.max(ranges[index]!, offset);
	}
	return ranges.at(-1);
}

function selectedText({ layout, ranges }: SelectableText, from: number, to: number): string {
	let text = "";
	for (let index = 0; index < ranges.length && ranges[index]! < to; index += 2) {
		const start = Math.max(ranges[index]!, from);
		const end = Math.min(ranges[index + 1]!, to);
		if (start < end) text += layout.text.slice(start, end);
	}
	return text;
}

function lineSpan({ block, layout, width, ranges }: SelectableText, line: number): LineSpan | undefined {
	const row = layout.lines[line]!;
	const ellipsis = rowEllipsis(block, layout, line, width);
	const end = ellipsis?.cut ?? row.end;
	let column = 0;
	let span: LineSpan | undefined;
	for (let index = layout.graphemeIndexAt(row.start); layout.graphemeStart(index) < end; index++) {
		const cells = layout.graphemeWidth(index);
		if (cells > 0 && isSelectable(ranges, layout.graphemeStart(index))) {
			span ??= { start: layout.graphemeStart(index), end: 0, left: column, right: 0 };
			span.end = layout.graphemeEnd(index);
			span.right = column + cells;
		}
		column += cells;
	}
	if (ellipsis) return withEllipsis(span, ranges, ellipsis);
	if (span || !row.hardBreak) return span;
	const selectedBreak =
		row.end < layout.text.length ? isSelectable(ranges, row.end) : ranges.at(-1) === layout.text.length;
	return selectedBreak ? { start: row.end, end: row.end, left: column, right: column } : undefined;
}

/** The span of a row, which takes in the ellipsis that ends the row where the ellipsis hides selectable text. */
function withEllipsis(
	span: LineSpan | undefined,
	ranges: readonly number[],
	ellipsis: RowEllipsis,
): LineSpan | undefined {
	const end = selectableEnd(ranges, ellipsis.end);
	if (end <= ellipsis.cut) return span;
	const start = span?.start ?? nearestSelectable(ranges, ellipsis.cut)!;
	return { start, end, left: span?.left ?? ellipsis.column, right: ellipsis.column + 1 };
}

/** The end of the selectable text before an offset, or -1 where there is none. */
function selectableEnd(ranges: readonly number[], offset: number): number {
	for (let index = ranges.length - 2; index >= 0; index -= 2) {
		if (ranges[index]! < offset) return Math.min(ranges[index + 1]!, offset);
	}
	return -1;
}

function logicalLine(text: string, offset: number): { start: number; end: number } {
	let start = offset;
	while (start > 0 && text[start - 1] !== "\n" && text[start - 1] !== "\r") start--;
	let end = offset;
	while (end < text.length && text[end] !== "\n" && text[end] !== "\r") end++;
	return { start, end };
}

function rowColumns(line: string, row: number, start: RowPoint | undefined, end: RowPoint | undefined) {
	return selectionColumns(row, { start, end }, visibleWidth(line), (column) => getGraphemeCellRange(line, column));
}

/** The boundary before the text that starts at the offset, which it moves with. */
function boundaryBefore(scope: Box, leaf: TextBlock, offset: number): TextPoint {
	return { kind: "text", scope, leaf, offset, boundary: true, heldStart: offset, heldEnd: offset + 1 };
}

/** The boundary after the text that ends at the offset, which it moves with. */
function boundaryAfter(scope: Box, leaf: TextBlock, offset: number): TextPoint {
	return { kind: "text", scope, leaf, offset, boundary: true, heldStart: offset - 1, heldEnd: offset };
}

function textGrapheme(scope: Box, leaf: TextBlock, offset: number, end: number): TextPoint {
	return { kind: "text", scope, leaf, offset, boundary: false, heldStart: offset, heldEnd: end };
}

function rowBoundary(scope: Box, leaf: AnsiComponentElement, row: number, col: number): RowPoint {
	return { kind: "row", scope, leaf, row, col, boundary: true };
}

function rowCell(scope: Box, leaf: AnsiComponentElement, row: number, col: number): RowPoint {
	return { kind: "row", scope, leaf, row, col, boundary: false };
}

function endOffset(text: SelectableText, point: TextPoint): number {
	const { layout } = text;
	const { length } = layout.text;
	if (point.boundary || point.offset >= length) return Math.min(point.offset, length);
	return ellipsisHiding(text, point.offset)?.end ?? layout.graphemeEnd(layout.graphemeIndexAt(point.offset));
}

/** The ellipsis that hides the text at an offset: one ending the offset's row, or a lineClamp that hides its row. */
function ellipsisHiding({ block, layout, width, rows }: SelectableText, offset: number): RowEllipsis | undefined {
	const ellipsis = rowEllipsis(block, layout, Math.min(layout.lineIndexAt(offset), rows - 1), width);
	return ellipsis && offset >= ellipsis.cut && offset < ellipsis.end ? ellipsis : undefined;
}

function rowWidth(leaf: AnsiComponentElement, row: number): number {
	return visibleWidth(leaf[renderedSymbol].lines[row] ?? "");
}

function shownRows(leaf: AnsiComponentElement, rect: Rect): { first: number; count: number } {
	const { lines, lineOffset } = leaf[renderedSymbol];
	return { first: lineOffset, count: Math.max(0, Math.min(rect.height, lines.length - lineOffset)) };
}

function segmentOf({ element, rect, selectable }: VisibleLeaf, y: number, scope: Box): RowSegment | undefined {
	if (isContain(element)) {
		return {
			left: rect.x,
			right: rect.x + rect.width,
			start: edgeOf(scope, element, false),
			end: edgeOf(scope, element, true),
		};
	}
	if (element instanceof TextBlock) {
		const text = selectableText(element, selectable);
		const line = y - rect.y;
		const span = line < text.rows ? lineSpan(text, line) : undefined;
		if (!span || span.left >= rect.width) return undefined;
		return {
			left: rect.x + span.left,
			right: rect.x + Math.min(span.right, rect.width),
			start: boundaryBefore(scope, element, span.start),
			end: boundaryAfter(scope, element, span.end),
		};
	}
	if (!(element instanceof AnsiComponentElement) || !selectableBy(element[layoutSymbol].style.userSelect, selectable)) {
		return undefined;
	}
	const rows = shownRows(element, rect);
	if (y - rect.y >= rows.count) return undefined;
	const row = rows.first + y - rect.y;
	return {
		left: rect.x,
		right: rect.x + rect.width,
		start: rowBoundary(scope, element, row, 0),
		end: rowBoundary(scope, element, row, rowWidth(element, row)),
	};
}

function leafStart({ element, rect, clip, selectable }: VisibleLeaf, scope: Box): ElementPoint | undefined {
	if (isContain(element)) return edgeOf(scope, element, false);
	const first = clip.y - rect.y;
	const end = first + clip.height;
	if (element instanceof TextBlock) {
		const text = selectableText(element, selectable);
		for (let line = first; line < Math.min(end, text.rows); line++) {
			const span = lineSpan(text, line);
			if (span) return boundaryBefore(scope, element, span.start);
		}
		return undefined;
	}
	if (!(element instanceof AnsiComponentElement) || !selectableBy(element[layoutSymbol].style.userSelect, selectable)) {
		return undefined;
	}
	const rows = shownRows(element, rect);
	return first < Math.min(end, rows.count) ? rowBoundary(scope, element, rows.first + first, 0) : undefined;
}

function leafEnd({ element, rect, clip, selectable }: VisibleLeaf, scope: Box): ElementPoint | undefined {
	if (isContain(element)) return edgeOf(scope, element, true);
	const first = clip.y - rect.y;
	const end = first + clip.height;
	if (element instanceof TextBlock) {
		const text = selectableText(element, selectable);
		for (let line = Math.min(end, text.rows) - 1; line >= first; line--) {
			const span = lineSpan(text, line);
			if (span) return boundaryAfter(scope, element, span.end);
		}
		return undefined;
	}
	if (!(element instanceof AnsiComponentElement) || !selectableBy(element[layoutSymbol].style.userSelect, selectable)) {
		return undefined;
	}
	const rows = shownRows(element, rect);
	const last = Math.min(end, rows.count) - 1;
	if (last < first) return undefined;
	const row = rows.first + last;
	return rowBoundary(scope, element, row, rowWidth(element, row));
}

function someVisibleLeaf(
	box: Box,
	{ rect, clip, bound }: Placed,
	selectable: boolean,
	visit: (leaf: VisibleLeaf) => boolean,
): boolean {
	if (clip.height === 0 && (bound.height === 0 || !overflows(box))) return false;
	const inner = childSelectable(box, selectable);
	let found = false;
	forEachVisibleChild(
		box,
		rect,
		clip,
		bound,
		(element, childScreen, childClip, childBound) => {
			if (found || !isPlaced(element)) return;
			found =
				element instanceof Box && !isContain(element)
					? someVisibleLeaf(element, { rect: childScreen, clip: childClip, bound: childBound }, inner, visit)
					: !isEmpty(childClip) && visit({ element, rect: childScreen, clip: childClip, selectable: inner });
		},
		undefined,
	);
	return found;
}

function isEmpty(rect: Rect): boolean {
	return rect.width === 0 || rect.height === 0;
}

function selectionHitAt(scope: Box, { rect, clip, bound }: Placed, x: number, y: number, selectable: boolean): Hit {
	const target = pointerTargetAt(scope, rect, clip, bound, x, y, isContain) ?? { element: scope, rect, clip, bound };
	const painted =
		target.element !== scope && isContain(target.element)
			? target
			: (elementInFlowAt(target.element, target.rect, target.clip, target.bound, x, y, isContain) ?? target);
	return { ...painted, selectable: selectableIn(scope, painted.element, selectable) };
}

/** Whether the parent of an element in the scope lets its children be selected, when the scope's parent does or not. */
function selectableIn(scope: Box, element: Element, selectable: boolean): boolean {
	for (let at = element === scope ? null : element.parentElement; at; at = at === scope ? null : at.parentElement) {
		const value = at[layoutSymbol].style.userSelect;
		if (value !== undefined) return value !== "none";
	}
	return selectable;
}

function graphemeAt(text: SelectableText, rect: Rect, x: number, y: number): number | undefined {
	const { block, layout, width, rows } = text;
	const line = y - rect.y;
	if (line >= rows) return undefined;
	const ellipsis = rowEllipsis(block, layout, line, width);
	if (ellipsis && x >= rect.x + ellipsis.column) return ellipsis.cut;
	const row = layout.lines[line]!;
	let left = rect.x;
	for (let index = layout.graphemeIndexAt(row.start); layout.graphemeStart(index) < row.end; index++) {
		const cells = layout.graphemeWidth(index);
		if (cells > 0 && x < left + cells) return layout.graphemeStart(index);
		left += cells;
	}
	return undefined;
}

function textPointAt(block: TextBlock, rect: Rect, x: number, y: number, selectable: boolean, scope: Box) {
	const text = selectableText(block, selectable);
	const start = graphemeAt(text, rect, x, y);
	if (start === undefined) return undefined;
	if (isSelectable(text.ranges, start)) {
		return textGrapheme(scope, block, start, text.layout.graphemeEnd(text.layout.graphemeIndexAt(start)));
	}
	const caret = nearestSelectable(text.ranges, start);
	if (caret === undefined) return undefined;
	return caret === text.ranges.at(-1) ? boundaryAfter(scope, block, caret) : boundaryBefore(scope, block, caret);
}

function startsSelection({ element, rect, selectable }: Hit, x: number, y: number): boolean {
	if (element instanceof TextControl) return false;
	let pressed: Element = element;
	if (element instanceof TextBlock) pressed = spanAt(element, x - rect.x, y - rect.y) ?? element;
	while (pressed !== element && pressed[layoutSymbol].style.userSelect === undefined) pressed = pressed.parentElement!;
	return selectableBy(pressed[layoutSymbol].style.userSelect, selectable);
}

function blankRows(box: Box, rect: Rect, top: number, bottom: number): number {
	if (bottom <= top) return 0;
	const shown = new Uint8Array(bottom - top);
	markShownRows(box, rect, top, bottom, shown);
	return shown.reduce((blank, row) => blank + (row === 0 ? 1 : 0), 0);
}

function markShownRows(box: Box, rect: Rect, top: number, bottom: number, shown: Uint8Array): void {
	const { children, style } = box[layoutSymbol];
	// The children of a column go down in order, which the lookup and the early stop rely on, while none is displaced.
	const column = style.flexDirection !== "row" && !hasDisplacedChildren(box);
	const originY = rect.y - clampedScrollOffset(box).top;
	const from = column && children.length >= MANY_CHILDREN ? firstVisibleChild(children, top - originY) : 0;
	for (let index = from; index < children.length; index++) {
		const child = children[index]!;
		if (!isPlaced(child)) continue;
		const placed = childRect(box, rect, child);
		if (placed.y >= bottom || placed.y + placed.height <= top) {
			if (overflows(child)) markShownRows(child as Box, placed, top, bottom, shown);
			else if (column && placed.y >= bottom) break;
			continue;
		}
		if (child instanceof Box) {
			markShownRows(child, placed, top, bottom, shown);
			continue;
		}
		const rows = child instanceof TextBlock ? selectableText(child, true).rows : placed.height;
		for (let y = Math.max(top, placed.y); y < Math.min(bottom, placed.y + rows); y++) {
			if (!(child instanceof AnsiComponentElement) || showsContent(child, placed, y)) shown[y - top] = 1;
		}
	}
}

function showsContent(leaf: AnsiComponentElement, rect: Rect, y: number): boolean {
	const { lines, lineOffset } = leaf[renderedSymbol];
	const line = lines[lineOffset + y - rect.y];
	return line !== undefined && (isImageLine(line) || stripTerminalSequences(line).trim() !== "");
}

function joinSeparators(separators: string, next: string): string {
	if (next === "\t" || !separators.endsWith("\n")) return separators + next;
	return next === "\n\n" && !separators.endsWith("\n\n") ? `${separators}\n` : separators;
}

function treeOrderOf(a: ElementPoint, b: ElementPoint): number | undefined {
	const elementA = elementOf(a);
	const elementB = elementOf(b);
	if (elementA !== elementB) return treeOrder(elementA, elementB);
	if (a.kind === "edge" && b.kind === "edge") return Number(a.after) - Number(b.after);
	if (a.kind === "edge" || b.kind === "edge") return undefined;
	const boundaryFirst = Number(!a.boundary) - Number(!b.boundary);
	if (a.kind === "text" && b.kind === "text") return a.offset - b.offset || boundaryFirst;
	if (a.kind === "row" && b.kind === "row") return a.row - b.row || a.col - b.col || boundaryFirst;
	return undefined;
}

function boundsOf(start: ElementPoint, end: ElementPoint): Bounds | undefined {
	const startPath = pathTo(start.scope, elementOf(start));
	const endPath = pathTo(end.scope, elementOf(end));
	if (!startPath || !endPath) return undefined;
	const startCutDepth = start.kind === "edge" ? startPath.length - 1 : startPath.length;
	const endCutDepth = end.kind === "edge" ? endPath.length - 1 : endPath.length;
	if (start.kind === "edge" && start.after) startPath[startCutDepth]! += 1;
	if (end.kind === "edge" && !end.after) endPath[endCutDepth]! -= 1;
	return { startPath, endPath, startCutDepth, endCutDepth };
}

function hasSelectableLeaf(element: Element, selectable: boolean): boolean {
	if (!isPlaced(element)) return false;
	if (element instanceof Box) {
		const inner = childSelectable(element, selectable);
		return element[layoutSymbol].children.some((child) => hasSelectableLeaf(child, inner));
	}
	if (element instanceof TextBlock) {
		return selectableText(element, selectable).ranges.length > 0;
	}
	if (element instanceof AnsiComponentElement) {
		return (
			selectableBy(element[layoutSymbol].style.userSelect, selectable) &&
			element[renderedSymbol].lines.some(isTextRow)
		);
	}
	return false;
}

function isTextRow(line: string): boolean {
	return !isImageLine(line) && stripTerminalSequences(line).trim() !== "";
}

/**
 * The point at the end of the last selectable text in the element, or at the start of the first, in the scope, where a
 * box set to contain counts as one piece. A hidden element or one in the top layer has none, but one not laid out yet
 * does.
 */
function textEdgeIn(element: Element, selectable: boolean, scope: Box, atEnd: boolean): ElementPoint | undefined {
	if (!element[layoutSymbol].placedByParent) return undefined;
	if (isContain(element)) return edgeOf(scope, element, atEnd);
	if (element instanceof Box) {
		const inner = childSelectable(element, selectable);
		const children = element[layoutSymbol].children;
		for (let index = 0; index < children.length; index++) {
			const point = textEdgeIn(children[atEnd ? children.length - 1 - index : index]!, inner, scope, atEnd);
			if (point) return point;
		}
		return undefined;
	}
	if (element instanceof TextBlock) {
		const { ranges } = selectableText(element, selectable);
		if (ranges.length === 0) return undefined;
		return atEnd ? boundaryAfter(scope, element, ranges.at(-1)!) : boundaryBefore(scope, element, ranges[0]!);
	}
	if (!(element instanceof AnsiComponentElement) || !selectableBy(element[layoutSymbol].style.userSelect, selectable)) {
		return undefined;
	}
	const { lines } = element[renderedSymbol];
	const row = atEnd ? lines.findLastIndex(isTextRow) : lines.findIndex(isTextRow);
	return row < 0 ? undefined : rowBoundary(scope, element, row, atEnd ? rowWidth(element, row) : 0);
}

function isLeaving(element: Element, parent: Element, leaves: (child: Element) => boolean): boolean {
	for (let current: Element | null = element; current; current = current.parentElement) {
		if (current.parentElement === parent) return leaves(current);
	}
	return false;
}

/**
 * Where a point inside a child of `parent` picked by `leaves` moves synchronously per WHATWG Live Range removal
 * semantics: the end of the nearest non-leaving selectable text before it in its scope, or else the start of the
 * nearest non-leaving one after it. Undefined when its scope also leaves or no selectable text remains in the scope.
 */
function removedChildUnder(
	point: ElementPoint,
	parent: Element,
	leaves: (child: Element) => boolean,
): Element | undefined {
	const { scope } = point;
	let removed = elementOf(point);
	while (removed.parentElement !== parent) {
		if (removed === scope || removed.parentElement === null) return undefined;
		removed = removed.parentElement;
	}
	return removed !== scope && leaves(removed) ? removed : undefined;
}

function walkTextBeside(
	scope: Box,
	removed: Element,
	before: boolean,
	visit: (sibling: Element, point: ElementPoint, isDirectSibling: boolean) => boolean,
): boolean {
	const step = before ? -1 : 1;
	for (let at = removed; at !== scope; ) {
		const container = at.parentElement;
		if (container === null) return false;
		const siblings = container[layoutSymbol].children;
		const selectable = selectableWithin(container);
		const isDirectSibling = at === removed;
		for (let index = siblings.indexOf(at) + step; index >= 0 && index < siblings.length; index += step) {
			const sibling = siblings[index]!;
			const edge = textEdgeIn(sibling, selectable, scope, before);
			if (edge && visit(sibling, edge, isDirectSibling)) return true;
		}
		at = container;
	}
	return false;
}

function removalPoint(
	point: ElementPoint,
	parent: Element,
	leaves: (child: Element) => boolean,
): ElementPoint | undefined {
	const { scope } = point;
	if (isLeaving(scope, parent, leaves)) return undefined;
	const removed = removedChildUnder(point, parent, leaves);
	if (!removed) return undefined;
	return textBeside(scope, removed, leaves, true) ?? textBeside(scope, removed, leaves, false);
}

/** The edge of the nearest non-leaving selectable text on one side of `removed` in its scope. */
function textBeside(
	scope: Box,
	removed: Element,
	leaves: (child: Element) => boolean,
	before: boolean,
): ElementPoint | undefined {
	let found: ElementPoint | undefined;
	walkTextBeside(scope, removed, before, (sibling, edge, isDirectSibling) => {
		if (isDirectSibling && leaves(sibling)) return false;
		found = edge;
		return true;
	});
	return found;
}

/**
 * Candidate fallback points for a volatile LegacyComponentBridge container (`legacy-bridge.ts:setChildren`), which
 * notifies removal of all children before immediately re-attaching surviving ones within the same synchronous layout.
 */
function bridgeRemovalPoints(
	point: ElementPoint,
	parent: Element,
	leaves: (child: Element) => boolean,
): ElementPoint[] | undefined {
	const removed = removedChildUnder(point, parent, leaves);
	if (!removed) return undefined;
	const points: ElementPoint[] = [];
	const collect = (before: boolean): boolean =>
		walkTextBeside(point.scope, removed, before, (sibling, edge, isDirectSibling) => {
			points.push(edge);
			return !isDirectSibling || !leaves(sibling);
		});
	if (!collect(true)) collect(false);
	return points;
}

/**
 * Where a point goes when `inserted` characters take the place of the `deleted` ones at `start`, as a browser moves the
 * boundary points of a live range: with the text it belongs to, or to `start` once that text is deleted.
 */
function shiftTextPoint(point: TextPoint, start: number, deleted: number, inserted: number): TextPoint {
	const { scope, leaf, offset, heldStart, heldEnd } = point;
	if (heldEnd <= start) return point;
	if (heldStart < start + deleted) return boundaryAfter(scope, leaf, start);
	const shift = inserted - deleted;
	return { ...point, offset: offset + shift, heldStart: heldStart + shift, heldEnd: heldEnd + shift };
}

function samePoint(a: ElementPoint, b: ElementPoint): boolean {
	if (a === b) return true;
	if (a.kind !== b.kind || a.scope !== b.scope) return false;
	if (a.kind === "text" && b.kind === "text") {
		return a.leaf === b.leaf && a.offset === b.offset && a.boundary === b.boundary;
	}
	if (a.kind === "row" && b.kind === "row") {
		return a.leaf === b.leaf && a.row === b.row && a.col === b.col && a.boundary === b.boundary;
	}
	if (a.kind === "edge" && b.kind === "edge") {
		return a.box === b.box && a.after === b.after;
	}
	return false;
}

function sameRange(
	a: SelectionRange<ElementPoint> | undefined,
	b: SelectionRange<ElementPoint> | undefined,
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return samePoint(a.start, b.start) && samePoint(a.end, b.end);
}

function hasSelectableBefore(children: readonly Element[], first: number, selectable: boolean): boolean {
	for (let index = 0; index < first; index++) {
		if (hasSelectableLeaf(children[index]!, selectable)) return true;
	}
	return false;
}

function isInside(element: Element, box: Box): boolean {
	for (let at = element.parentElement; at; at = at.parentElement) if (at === box) return true;
	return false;
}

/** Whether two elements are in children of a row that touch, so that nothing shows between them. */
function touchInRow(row: Box, before: Element, after: Element): boolean {
	if (columnGapOf(row[layoutSymbol].style) > 0) return false;
	const shown = row[layoutSymbol].children.filter((child) => child[layoutSymbol].inFlow);
	const holds = (element: Element) => (child: Element) => child === element || (child instanceof Box && isInside(element, child));
	return shown.findIndex(holds(after)) === shown.findIndex(holds(before)) + 1;
}

interface CopyPrefix {
	readonly text: string;
	readonly box: Box;
}

interface CopiedLeaf {
	readonly leaf: Element;
	readonly bottom: number;
	readonly text: string;
}

class TextCollector {
	text = "";
	private readonly root: Box;
	private readonly start: ElementPoint;
	private readonly end: ElementPoint;
	private readonly bounds: Bounds;
	private last: CopiedLeaf | undefined;
	private separators = "";
	/** Prefixes of boxes the selection takes from their start, outermost first, until their first text takes them. */
	private pendingPrefixes: CopyPrefix[] = [];
	/** Prefixes of the first text, outermost first. Each goes in only once text from outside its box follows. */
	private heldPrefixes: CopyPrefix[] = [];

	constructor(root: Box, start: ElementPoint, end: ElementPoint, bounds: Bounds) {
		this.root = root;
		this.start = start;
		this.end = end;
		this.bounds = bounds;
	}

	visit(box: Box, rect: Rect, depth: number, onStart: boolean, onEnd: boolean, selectable: boolean): void {
		const { startPath, endPath, startCutDepth, endCutDepth } = this.bounds;
		const children = box[layoutSymbol].children;
		const inner = childSelectable(box, selectable);
		const first = onStart ? startPath[depth]! : 0;
		const last = onEnd ? endPath[depth]! : children.length - 1;
		const prefix = box[layoutSymbol].extras?.copyPrefix;
		if (prefix !== undefined) this.pendingPrefixes.push({ text: prefix, box });
		if (this.pendingPrefixes.length > 0 && first > 0 && hasSelectableBefore(children, first, inner)) {
			this.pendingPrefixes = [];
		}
		for (let index = first; index <= last; index++) {
			const child = children[index]!;
			if (!isPlaced(child)) continue;
			const screen = childRect(box, rect, child);
			const childOnStart = onStart && index === first && depth < startCutDepth;
			const childOnEnd = onEnd && index === last && depth < endCutDepth;
			if (child instanceof Box) this.visit(child, screen, depth + 1, childOnStart, childOnEnd, inner);
			else if (child instanceof TextBlock) this.addText(child, screen, childOnStart, childOnEnd, inner);
			else if (child instanceof AnsiComponentElement && selectableBy(child[layoutSymbol].style.userSelect, inner)) {
				this.addRows(child, screen, childOnStart, childOnEnd);
			}
		}
		if (this.pendingPrefixes.at(-1)?.box === box) this.pendingPrefixes.pop();
	}

	private addText(block: TextBlock, rect: Rect, onStart: boolean, onEnd: boolean, selectable: boolean): void {
		const { start, end } = this;
		const text = selectableText(block, selectable);
		const length = text.layout.text.length;
		const from = onStart && start.kind === "text" ? Math.min(start.offset, length) : 0;
		const to = onEnd && end.kind === "text" ? endOffset(text, end) : length;
		const piece = selectedText(text, from, to);
		if (piece === "" && !selectableBy(block[layoutSymbol].style.userSelect, selectable)) return;
		const startsAfterText = text.ranges.length > 0 && from > text.ranges[0]!;
		if (piece === "") {
			if (startsAfterText) this.pendingPrefixes = [];
			this.add(block, rect, "");
			return;
		}
		this.add(block, rect, piece, this.takePrefixes(!startsAfterText));
	}

	private addRows(leaf: AnsiComponentElement, rect: Rect, onStart: boolean, onEnd: boolean): void {
		const start = onStart && this.start.kind === "row" ? this.start : undefined;
		const end = onEnd && this.end.kind === "row" ? this.end : undefined;
		const { lines } = leaf[renderedSymbol];
		const rows: string[] = [];
		const last = Math.min(end?.row ?? lines.length - 1, lines.length - 1);
		for (let row = start?.row ?? 0; row <= last; row++) {
			const line = lines[row]!;
			if (isImageLine(line)) continue;
			const columns = rowColumns(line, row, start, end);
			rows.push(
				stripTerminalSequences(sliceByColumn(line, columns.start, Math.max(0, columns.end - columns.start), true)).trimEnd(),
			);
		}
		const startsInside = start !== undefined && (start.row > 0 || start.col > 0);
		if (rows.some((row) => row !== "")) this.add(leaf, rect, rows.join("\n"), this.takePrefixes(!startsInside));
		else if (startsInside) this.pendingPrefixes = [];
	}

	private takePrefixes(fromStart: boolean): CopyPrefix[] {
		const prefixes = fromStart ? this.pendingPrefixes : [];
		this.pendingPrefixes = [];
		return prefixes;
	}

	private add(leaf: Element, rect: Rect, piece: string, prefixes: CopyPrefix[] = []): void {
		if (!this.last && piece === "") return;
		if (this.last) this.separators = joinSeparators(this.separators, this.separator(this.last, leaf, rect.y, piece));
		this.last = { leaf, bottom: rect.y + rect.height, text: piece };
		if (piece === "") return;
		if (this.text === "") {
			this.heldPrefixes = prefixes;
			this.text = this.separators + piece;
		} else {
			const held = this.heldPrefixes;
			// The boxes nest, so text inside the innermost one is inside them all.
			while (held.length > 0 && !isInside(leaf, held.at(-1)!.box)) this.text = held.pop()!.text + this.text;
			this.text += this.separators + prefixes.map((prefix) => prefix.text).join("") + piece;
		}
		this.separators = "";
	}

	private separator(previous: CopiedLeaf, next: Element, top: number, piece: string): string {
		const ancestor = commonAncestor(previous.leaf, next);
		if (!ancestor) return "\n";
		if (ancestor[layoutSymbol].style.flexDirection === "row") {
			// Two texts that touch with a space between them read as one line, and not as two columns.
			const spaced = previous.text !== "" && piece !== "" && (previous.text.endsWith(" ") || piece.startsWith(" "));
			return spaced && touchInRow(ancestor, previous.leaf, next) ? "" : "\t";
		}
		const placed = placementIn(this.root, ancestor);
		return placed && blankRows(ancestor, placed.rect, previous.bottom, top) > 0 ? "\n\n" : "\n";
	}
}

export class ElementSelectionModel implements SelectionModel<ElementPoint> {
	private readonly document: TuiDocument;
	private readonly cells: () => CellBuffer | undefined;
	private readonly onLegacyScrollbar: (x: number, y: number) => boolean;
	private readonly linesBeforeEffects = new Map<AnsiComponentElement, readonly string[]>();
	private removing: { readonly parent: Element; readonly leaves: (child: Element) => boolean } | undefined;

	constructor(
		document: TuiDocument,
		cells: () => CellBuffer | undefined,
		onLegacyScrollbar: (x: number, y: number) => boolean,
	) {
		this.document = document;
		this.cells = cells;
		this.onLegacyScrollbar = onLegacyScrollbar;
	}

	withRemoving<T>(parent: Element, leaves: (child: Element) => boolean, run: () => T): T {
		const outer = this.removing;
		this.removing = { parent, leaves };
		try {
			return run();
		} finally {
			this.removing = outer;
		}
	}

	pressAt(x: number, y: number, overOverlay: boolean): ElementPoint | undefined {
		const base = selectionBaseAt(this.document, x, y);
		if (!base || (base === this.document.root && overOverlay)) return undefined;
		const placed = placementIn(this.document.root, base);
		if (!placed || placed.clip.width === 0 || placed.clip.height === 0) return undefined;
		const { clip } = placed;
		const column = clamp(x, clip.x, clip.x + clip.width - 1);
		const row = clamp(y, clip.y, clip.y + clip.height - 1);
		return this.inFrame(() => {
			const pressed =
				pointerTargetAt(base, placed.rect, clip, placed.bound, column, row) ?? { ...placed, element: base };
			const selectable = selectableWithin(pressed.element.parentElement);
			if (!startsSelection({ ...pressed, selectable }, column, row)) return undefined;
			let point = this.pointIn(closestContain(pressed.element, base), column, row, undefined);
			// A press beside a box set to contain starts at the nearest text in it, as on any margin. From the box's edge, a
			// drag could only take all of the box or none of it.
			while (point?.kind === "edge") point = this.pointIn(point.box, column, row, undefined);
			return point;
		});
	}

	pointAt(x: number, y: number, anchor: ElementPoint): ElementPoint | undefined {
		if (overInertContent(this.document, x, y)) return undefined;
		return this.inFrame(() => this.pointIn(anchor.scope, x, y, anchor));
	}

	scrollViewOf(point: ElementPoint): ScrollViewComponent | undefined {
		for (let at = elementOf(point).parentElement; at; at = at.parentElement) {
			if (at instanceof ScrollView) return scrollViewComponentOf(at);
			if (at[layoutSymbol].topLayer) return undefined;
		}
		return undefined;
	}

	/** The element of the top layer the selection is in, which paints over it; undefined for a selection on the page. */
	layerOf({ start }: SelectionRange<ElementPoint>): Element | undefined {
		for (let at: Element | null = start.scope; at; at = at.parentElement) if (at[layoutSymbol].topLayer) return at;
		return undefined;
	}

	compare(a: ElementPoint, b: ElementPoint): number | undefined {
		return a.scope === b.scope ? treeOrderOf(a, b) : undefined;
	}

	wordAt(point: ElementPoint): SelectionRange<ElementPoint> | undefined {
		if (point.kind === "edge" || point.boundary) return { start: point, end: point };
		const { scope } = point;
		if (point.kind === "row") {
			const line = stripTerminalSequences(point.leaf[renderedSymbol].lines[point.row] ?? "");
			const word = wordAround(line, point.col, visibleWidth);
			return (
				word && {
					start: rowBoundary(scope, point.leaf, point.row, word.start),
					end: rowBoundary(scope, point.leaf, point.row, word.end),
				}
			);
		}
		const { text } = this.inFrame(() => selectableText(point.leaf, true)).layout;
		const line = logicalLine(text, point.offset);
		const word = wordAround(text.slice(line.start, line.end), point.offset - line.start, (segment) => segment.length);
		return (
			word && {
				start: boundaryBefore(scope, point.leaf, line.start + word.start),
				end: boundaryAfter(scope, point.leaf, line.start + word.end),
			}
		);
	}

	lineAt(point: ElementPoint): SelectionRange<ElementPoint> {
		const { scope } = point;
		if (point.kind === "edge") return { start: point, end: point };
		if (point.kind === "row") {
			return {
				start: rowBoundary(scope, point.leaf, point.row, 0),
				end: rowBoundary(scope, point.leaf, point.row, rowWidth(point.leaf, point.row)),
			};
		}
		const line = logicalLine(this.inFrame(() => selectableText(point.leaf, true)).layout.text, point.offset);
		return { start: boundaryBefore(scope, point.leaf, line.start), end: boundaryAfter(scope, point.leaf, line.end) };
	}

	textOf({ start, end }: SelectionRange<ElementPoint>): string | undefined {
		const { scope } = start;
		const placed = end.scope === scope ? placementIn(this.document.root, scope) : undefined;
		const bounds = placed && boundsOf(start, end);
		if (!placed || !bounds) return undefined;
		const collector = new TextCollector(this.document.root, start, end, bounds);
		this.inFrame(() => collector.visit(scope, placed.rect, 0, true, true, selectableWithin(scope.parentElement)));
		return collector.text === "" ? undefined : collector.text;
	}

	linkAt(x: number, y: number): string | undefined {
		const hit = hitTest(this.document, x, y);
		if (!hit || (!hit.layer && this.onLegacyScrollbar(x, y))) return undefined;
		if (!(hit.element instanceof AnsiComponentElement)) return hrefAround(hit.element);
		const cells = this.cells();
		return cells?.hrefs[clamp(y, 0, cells.height - 1) * cells.width + clamp(x, 0, cells.width - 1)] || undefined;
	}

	isAttached(point: ElementPoint): boolean {
		const element = elementOf(point);
		if (this.removing && isLeaving(element, this.removing.parent, this.removing.leaves)) return false;
		if (!element.isConnected || pathTo(point.scope, element) === undefined) return false;
		// A selection in a dialog ends when the dialog closes, also when the dialog stays in the document to open again.
		for (let at: Element | null = point.scope; at; at = at.parentElement) {
			if (at instanceof Dialog && !at.open) return false;
		}
		return true;
	}

	beforeEffects(points: readonly ElementPoint[]): void {
		this.linesBeforeEffects.clear();
		for (const point of points) {
			if (point.kind === "row") this.linesBeforeEffects.set(point.leaf, point.leaf[renderedSymbol].lines);
		}
	}

	afterEffects(points: readonly ElementPoint[]): Map<ElementPoint, ElementPoint> {
		const moved = new Map<ElementPoint, ElementPoint>();
		for (const [leaf, before] of this.linesBeforeEffects) {
			const delta = topPaddingDelta(before, leaf[renderedSymbol].lines);
			if (delta === 0) continue;
			for (const point of points) {
				if (point.kind === "row" && point.leaf === leaf) moved.set(point, { ...point, row: Math.max(0, point.row + delta) });
			}
		}
		return moved;
	}

	clearEffects(): void {
		this.linesBeforeEffects.clear();
	}

	highlight({ start, end }: SelectionRange<ElementPoint>, buffer: CellBuffer, rowShift: number): void {
		const { scope } = start;
		const placed = placementIn(this.document.root, scope);
		const bounds = placed && boundsOf(start, end);
		if (!placed || !bounds) return;
		const { startPath, endPath, startCutDepth, endCutDepth } = bounds;
		const visit = (
			box: Box,
			rect: Rect,
			clip: Rect,
			bound: Rect,
			depth: number,
			onStart: boolean,
			onEnd: boolean,
			selectable: boolean,
		): void => {
			const inner = childSelectable(box, selectable);
			const first = onStart ? startPath[depth]! : 0;
			const last = onEnd ? endPath[depth]! : Number.POSITIVE_INFINITY;
			forEachVisibleChild(
				box,
				rect,
				clip,
				bound,
				(child, childScreen, childClip, childBound, _state, index) => {
					if (index < first || index > last || !isPlaced(child)) return;
					const childOnStart = onStart && index === first && depth < startCutDepth;
					const childOnEnd = onEnd && index === last && depth < endCutDepth;
					if (child instanceof Box) {
						visit(child, childScreen, childClip, childBound, depth + 1, childOnStart, childOnEnd, inner);
					} else if (child instanceof TextBlock) {
						const text = selectableText(child, inner);
						const from = childOnStart && start.kind === "text" ? start.offset : 0;
						const to = childOnEnd && end.kind === "text" ? endOffset(text, end) : Number.POSITIVE_INFINITY;
						highlightText(child, text, childScreen, childClip, from, to, buffer, rowShift);
					} else if (child instanceof AnsiComponentElement && selectableBy(child[layoutSymbol].style.userSelect, inner)) {
						const rowStart = childOnStart && start.kind === "row" ? start : undefined;
						const rowEnd = childOnEnd && end.kind === "row" ? end : undefined;
						highlightRows(child, childScreen, childClip, rowStart, rowEnd, buffer, rowShift);
					}
				},
				undefined,
			);
		};
		this.inFrame(() =>
			visit(scope, placed.rect, placed.clip, placed.bound, 0, true, true, selectableWithin(scope.parentElement)),
		);
	}

	private inFrame<T>(read: () => T): T {
		return inDocumentFrame(this.document[textSweepSymbol], read);
	}

	private pointIn(scope: Box, x: number, y: number, anchor: ElementPoint | undefined): ElementPoint | undefined {
		const placed = placementIn(this.document.root, scope);
		if (!placed || placed.clip.width === 0 || placed.clip.height === 0) return undefined;
		const { clip } = placed;
		const column = clamp(x, clip.x, clip.x + clip.width - 1);
		const row = clamp(y, clip.y, clip.y + clip.height - 1);
		const selectable = selectableWithin(scope.parentElement);
		const hit = selectionHitAt(scope, placed, column, row, selectable);
		const { element } = hit;
		if (anchor && element !== scope && isContain(element)) return edgeToward(anchor, element);
		if (element instanceof AnsiComponentElement && selectableBy(element[layoutSymbol].style.userSelect, hit.selectable)) {
			const rows = shownRows(element, hit.rect);
			if (row - hit.rect.y < rows.count) {
				return rowCell(scope, element, rows.first + row - hit.rect.y, column - hit.rect.x);
			}
		}
		if (element instanceof TextBlock) {
			const point = textPointAt(element, hit.rect, column, row, hit.selectable, scope);
			if (point) return point;
		}
		return this.nearestOnRow(scope, placed, column, row) ?? this.nearestOffRow(scope, placed, row);
	}

	private nearestOnRow(scope: Box, placed: Placed, column: number, row: number): ElementPoint | undefined {
		const segments: RowSegment[] = [];
		someVisibleLeaf(scope, rowsIn(placed, row, row + 1), selectableWithin(scope.parentElement), (leaf) => {
			const segment = segmentOf(leaf, row, scope);
			if (segment) segments.push(segment);
			return false;
		});
		if (segments.length === 0) return undefined;
		segments.sort((a, b) => a.left - b.left);
		return segments.find((segment) => segment.right > column)?.start ?? segments.at(-1)!.end;
	}

	private nearestOffRow(scope: Box, placed: Placed, row: number): ElementPoint | undefined {
		const selectable = selectableWithin(scope.parentElement);
		const { clip } = placed;
		let point: ElementPoint | undefined;
		someVisibleLeaf(scope, rowsIn(placed, row + 1, clip.y + clip.height), selectable, (leaf) => {
			point = leafStart(leaf, scope);
			return point !== undefined;
		});
		if (point) return point;
		someVisibleLeaf(scope, rowsIn(placed, clip.y, row), selectable, (leaf) => {
			point = leafEnd(leaf, scope) ?? point;
			return false;
		});
		return point;
	}
}

function invertCells(buffer: CellBuffer, leaf: Element, y: number, from: number, to: number, clip: Rect): void {
	if (y < 0 || y >= buffer.height) return;
	const start = Math.max(from, clip.x, 0);
	const end = Math.min(to, clip.x + clip.width, buffer.width);
	const row = y * buffer.width;
	for (let cell = row + start; cell < row + end; cell++) {
		if (!buffer.paintedOver(cell, leaf)) buffer.attrs[cell]! |= CellAttr.Inverse;
	}
}

function highlightText(
	leaf: TextBlock,
	text: SelectableText,
	rect: Rect,
	clip: Rect,
	from: number,
	to: number,
	buffer: CellBuffer,
	rowShift: number,
): void {
	const { layout, ranges, rows } = text;
	const endLine = Math.min(clip.y + clip.height - rect.y, rows);
	for (let line = Math.max(clip.y - rect.y, layout.lineIndexAt(from)); line < endLine; line++) {
		const row = layout.lines[line]!;
		if (row.start >= to) break;
		const rowEnd = rowEllipsis(leaf, layout, line, text.width)?.cut ?? row.end;
		let x = rect.x;
		for (let index = layout.graphemeIndexAt(row.start); layout.graphemeStart(index) < rowEnd; index++) {
			const offset = layout.graphemeStart(index);
			if (offset >= to) break;
			const width = layout.graphemeWidth(index);
			if (width > 0 && offset >= from && isSelectable(ranges, offset)) {
				invertCells(buffer, leaf, rect.y + line - rowShift, x, x + width, clip);
			}
			x += width;
		}
	}
}

function highlightRows(
	leaf: AnsiComponentElement,
	rect: Rect,
	clip: Rect,
	start: RowPoint | undefined,
	end: RowPoint | undefined,
	buffer: CellBuffer,
	rowShift: number,
): void {
	const { lines } = leaf[renderedSymbol];
	const rows = shownRows(leaf, rect);
	const last = Math.min(rows.count, clip.y + clip.height - rect.y);
	for (let shown = Math.max(0, clip.y - rect.y); shown < last; shown++) {
		const row = rows.first + shown;
		if ((start && row < start.row) || (end && row > end.row)) continue;
		const line = lines[row]!;
		if (isImageLine(line)) continue;
		const columns = rowColumns(line, row, start, end);
		invertCells(buffer, leaf, rect.y + shown - rowShift, rect.x + columns.start, rect.x + columns.end, clip);
	}
}

/** The selection in the text of a document, outside its text controls. */
export class PageSelection extends TextSelection<ElementPoint> implements SelectionHolder, TextChangeObserver {
	private readonly document: TuiDocument;
	private readonly elementModel: ElementSelectionModel;
	private notifiedRange: SelectionRange<ElementPoint> | undefined;
	/**
	 * Candidate edges collected during a volatile LegacyComponentBridge container projection, settled synchronously by
	 * `dropDetached()` at the end of the same `layoutFrame()` pass. Never used for real DOM mutations.
	 */
	private bridgeFallbacks: Map<ElementPoint, readonly ElementPoint[]> | undefined;

	constructor(document: TuiDocument, model: ElementSelectionModel) {
		super(model);
		this.document = document;
		this.elementModel = model;
	}

	override pressAt(x: number, y: number, overOverlay: boolean): void {
		this.bridgeFallbacks = undefined;
		takeSelection(this.document.root, this);
		super.pressAt(x, y, overOverlay);
		this.notifyIfChanged();
	}

	override dragTo(x: number, y: number): void {
		super.dragTo(x, y);
		this.notifyIfChanged();
	}

	override extendAfterScroll(x: number, y: number, scrollView: ScrollViewComponent): void {
		super.extendAfterScroll(x, y, scrollView);
		this.notifyIfChanged();
	}

	override extendAcrossScroll(x: number, y: number, scroll: () => void): void {
		super.extendAcrossScroll(x, y, scroll);
		this.notifyIfChanged();
	}

	override releaseAt(x: number, y: number): SelectionRelease | undefined {
		this.settleBridge();
		const release = super.releaseAt(x, y);
		this.notifyIfChanged();
		return release;
	}

	override releaseLost(): SelectionRelease | undefined {
		const release = super.releaseLost();
		this.notifyIfChanged();
		return release;
	}

	override clear(): void {
		this.bridgeFallbacks = undefined;
		super.clear();
		this.notifyIfChanged();
	}

	protected override releaseExtends(inPlace: boolean): boolean {
		return !inPlace;
	}

	override dropDetached(): void {
		this.settleBridge();
		super.dropDetached();
		if (!this.pressing && this.range() === undefined) {
			this.clear();
			return;
		}
		this.notifyIfChanged();
	}

	override afterEffects(layout: LayoutFrame): void {
		super.afterEffects(layout);
		this.notifyIfChanged();
	}

	[collapseSelectionSymbol](): void {
		this.clear();
	}

	[observesTextBlockSymbol](block: TextBlock): boolean {
		return this.points().some((point) => point.kind === "text" && point.leaf === block);
	}

	[textReplacedSymbol](block: TextBlock, start: number, deleted: number, inserted: number): void {
		this.movePoints((point) =>
			point.kind === "text" && point.leaf === block ? shiftTextPoint(point, start, deleted, inserted) : point,
		);
		if (!this.pressing && this.range() === undefined) {
			this.clear();
			return;
		}
		this.notifyIfChanged();
	}

	[removingChildrenSymbol](parent: Element, leaves: (child: Element) => boolean): void {
		if (parent[layoutSymbol].extras?.layoutChanges === "volatile") {
			inDocumentFrame(this.document[textSweepSymbol], () => {
				for (const point of this.points()) {
					const chain = [point, ...(this.bridgeFallbacks?.get(point) ?? [])];
					const current = chain.findIndex((candidate) => this.elementModel.isAttached(candidate));
					const next = current < 0 ? undefined : bridgeRemovalPoints(chain[current]!, parent, leaves);
					if (!next) continue;
					this.bridgeFallbacks ??= new Map();
					this.bridgeFallbacks.set(point, [...chain.slice(1, current + 1), ...next]);
				}
			});
			return;
		}
		this.elementModel.withRemoving(parent, leaves, () => {
			inDocumentFrame(this.document[textSweepSymbol], () => {
				if (!this.pressSelectedNothing) {
					this.movePoints((point) =>
						isLeaving(elementOf(point), parent, leaves) ? (removalPoint(point, parent, leaves) ?? point) : point,
					);
				}
			});
			super.dropDetached();
		});
		if (!this.pressing && this.range() === undefined) {
			this.clear();
			return;
		}
		this.notifyIfChanged();
	}

	private settleBridge(): void {
		const { bridgeFallbacks } = this;
		if (!bridgeFallbacks) return;
		this.bridgeFallbacks = undefined;
		if (!this.pressSelectedNothing) {
			this.movePoints(
				(point) =>
					[point, ...(bridgeFallbacks.get(point) ?? [])].find((candidate) =>
						this.elementModel.isAttached(candidate),
					) ?? point,
			);
		}
	}

	private notifyIfChanged(): void {
		const current = this.range();
		if (sameRange(this.notifiedRange, current)) return;
		this.notifiedRange = current;
		notifyDocumentSelectionChange(this.document);
	}
}
