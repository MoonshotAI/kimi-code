import type { TerminalColorMode } from "../colors.ts";
import type { TerminalColors } from "../terminal-colors.ts";
import { isImageLine } from "../terminal-image.ts";
import { SEGMENT_RESET } from "../tui.ts";
import { sliceWithWidth, visibleWidth } from "../utils.ts";
import { parseAnsiLine, type ParsedLine, serializeCells, shownWidth } from "./ansi-line.ts";
import { AnsiComponentElement, renderedSymbol } from "./ansi-component-element.ts";
import {
	CellBuffer,
	CellColors,
	cellColor,
	coveredCells,
	fadeOver,
	PLAIN_CELL_COLORS,
	paintBackdrop,
	resetFullMixTable,
	TRANSPARENT,
} from "./cell-buffer.ts";
import type { Theme } from "./color.ts";
import {
	type BaseBoxStyle,
	Box,
	bordersOf,
	createDocumentRoot,
	dispatchEvent,
	type Element,
	EMPTY_RECT,
	ensureExtras,
	hasDisplacedChildren,
	hostOf,
	intersect,
	layoutSymbol,
	overflows,
	type PaintContext,
	type Rect,
	rootOf,
	ScrollView,
	scrollMetricsSymbol,
	takesPointer,
	takesPointerBy,
	topLayerHooksOf,
} from "./element.ts";
import {
	addListener,
	dispatchToDocument,
	type ListenedEvent,
	type ListenerOptions,
	type Listeners,
	removeListener,
	TuiEvent,
} from "./events.ts";
import type { FrameLayer, ImagePlacement } from "./image-placement.ts";
import {
	canvasHooksOf,
	childScreenRect,
	contentFrame,
	refreshLayout,
	screenRect,
	withStandaloneLayout,
} from "./layout.ts";
import { cellLine, isScrollableElement, paintScrollbars } from "./scrollbar.ts";
import { inDocumentFrame, spanAt, TextBlock, TextSweep, textSweepSymbol, withTemporaryText } from "./text.ts";
import { TextArea, TextControl } from "./text-control.ts";

export interface DocumentHost {
	requestRender(): void;
	readonly colorMode?: TerminalColorMode;
	readonly showHardwareCursor?: () => boolean;
	onDomFocusChange?(activeElement: Element | null): void;
	captureLegacyFocus?(): (() => void) | undefined;
	copyToClipboard?(text: string): void;
	readonly copyOnSelect?: () => boolean;
	/**
	 * Lays the document out right away if it, or something else the host lays out with it, changed since its last layout.
	 * Called before something reads where an element is. Without it, a document that changed is laid out in the size it
	 * had last.
	 */
	flushLayout?(): void;
}

export interface CursorPosition {
	readonly row: number;
	readonly col: number;
}

interface Frame {
	readonly buffer: CellBuffer;
	cursor: CursorPosition | null;
	images: ImagePlacement[];
	readonly topLayer?: boolean;
}

interface ComponentLine {
	readonly line: string;
	readonly lineWidth: number;
	readonly boxStart: number;
	readonly boxEnd: number;
}

/** A column with this many children looks its first visible child up instead of walking to it. */
export const MANY_CHILDREN = 32;

export const cellColorsSymbol = Symbol("pi-tui.dom.cellColors");

/** The events a document sends itself, to its own listeners; those of its elements go to the elements. */
export interface TuiDocumentEventMap {
	/** Sent after what is selected in the document changed, whether the user or code changed it. */
	selectionchange: TuiEvent<TuiDocument, TuiDocument>;
}

export class TuiDocument {
	/**
	 * Created with the document and never replaced. Its box is always the viewport, so its own size and flex item
	 * styles have no effect, while padding, flexDirection, flexWrap and the gaps do.
	 */
	readonly root: Box;
	/** The ScrollView that scrolls the whole page. Set by the host. */
	scrollingElement: ScrollView | null = null;
	/** @internal */
	readonly [textSweepSymbol] = new TextSweep();
	/** @internal The theme and the colors the terminal reported, which the cells of the document are painted with. */
	[cellColorsSymbol] = PLAIN_CELL_COLORS;
	private readonly listeners: Listeners = [];

	constructor(host: DocumentHost) {
		this.root = createDocumentRoot(host);
		const extras = ensureExtras(this.root[layoutSymbol]);
		extras.document = this;
		extras.layOutAgain = () => refreshLayout(this);
	}

	addEventListener<K extends keyof TuiDocumentEventMap>(
		type: K,
		listener: (event: ListenedEvent<TuiDocumentEventMap[K], this>) => void,
		options?: ListenerOptions,
	): void {
		addListener(this.listeners, type, listener, options);
	}

	removeEventListener<K extends keyof TuiDocumentEventMap>(
		type: K,
		listener: (event: ListenedEvent<TuiDocumentEventMap[K], this>) => void,
		options?: { readonly capture?: boolean },
	): void {
		removeListener(this.listeners, type, listener, options?.capture ?? false);
	}

	/** Sends the event to the listeners of the document; returns false when one cancelled it. */
	dispatchEvent<K extends keyof TuiDocumentEventMap>(event: TuiDocumentEventMap[K] & { readonly type: K }): boolean {
		return dispatchToDocument(this, event, this.listeners);
	}

	/** The element that currently holds keyboard focus in this document, or null when none does. */
	get activeElement(): Element | null {
		return this.root[layoutSymbol].extras?.activeElement ?? null;
	}

	/** The colors that elements name with themeColor(). Assigning another theme repaints the document. */
	get theme(): Theme | null {
		return this[cellColorsSymbol].theme;
	}

	set theme(theme: Theme | null) {
		const colors = this[cellColorsSymbol];
		if (theme === colors.theme) return;
		this[cellColorsSymbol] = new CellColors(theme, colors.terminal);
		hostOf(this.root)?.requestRender();
	}
}

/** Tells the listeners of the document that what is selected in it changed. */
export function notifyDocumentSelectionChange(document: TuiDocument): void {
	document.dispatchEvent(new TuiEvent<TuiDocument, TuiDocument, "selectionchange">("selectionchange"));
}

/** The document the element is in, or else the one of the screen that runs; see Element.ownerDocument. */
export function getOwnerDocument(element: Element): TuiDocument | null {
	return element.ownerDocument;
}

/** Sets the colors the terminal reported, which colors with an opacity are mixed with, and repaints the document. */
export function setTerminalColors(document: TuiDocument, terminal: TerminalColors): void {
	document[cellColorsSymbol] = new CellColors(document.theme, terminal);
	hostOf(document.root)?.requestRender();
}

/** Paints the document, its top layer over the rest, and ends its frame. */
export function paintDocument(document: TuiDocument, buffer: CellBuffer): CursorPosition | null {
	const cursor = paintTree(document, buffer, []);
	const topCursor = paintTopLayer(document, buffer, 0, []);
	endDocumentFrame(document);
	return topCursor ?? cursor;
}

/** Paints the document without its top layer, for a host that paints more between the two. */
export function paintTree(document: TuiDocument, buffer: CellBuffer, images: ImagePlacement[]): CursorPosition | null {
	const frame: Frame = { buffer, cursor: null, images };
	buffer.colors = document[cellColorsSymbol];
	const { root } = document;
	const { rect } = root[layoutSymbol];
	inDocumentFrame(document[textSweepSymbol], () => paintElement(root, rect, rect, rect, frame));
	return frame.cursor;
}

/**
 * Paints the elements of the top layer, the last shown on top, `rowOffset` rows higher than they are laid out. Each
 * one first blanks the cells under its box, so nothing under it shows through. A modal one first paints its backdrop
 * over all that is under it, and covers the screen so no image under it shows. `paintOver` paints what goes over an
 * element, such as the selection in it, before the elements above it.
 */
export function paintTopLayer(
	document: TuiDocument,
	buffer: CellBuffer,
	rowOffset: number,
	layers: FrameLayer[],
	paintOver?: (element: Element) => void,
): CursorPosition | null {
	const frame: Frame = { buffer, cursor: null, images: [], topLayer: true };
	buffer.colors = document[cellColorsSymbol];
	const viewport = { x: 0, y: 0, width: buffer.width, height: buffer.height };
	inDocumentFrame(document[textSweepSymbol], () => {
		for (const rect of topLayerRects(document, rowOffset)) {
			if (rect.modal) {
				paintBackdrop(buffer);
				layers.push({ images: [], boxes: [viewport] });
			}
			const clip = intersect(rect.rect, viewport);
			if (clip.width === 0 || clip.height === 0) continue;
			const blank = cellLine(" ".repeat(clip.width), 0);
			for (let y = clip.y; y < clip.y + clip.height; y++) {
				buffer.writeLine(blank, clip.x, y, clip.x, clip.x + clip.width, rect.element);
			}
			const images: ImagePlacement[] = [];
			frame.images = images;
			paintElement(rect.element, rect.rect, clip, clip, frame);
			paintOver?.(rect.element);
			layers.push({ images, boxes: [rect.rect] });
		}
	});
	return frame.cursor;
}

/** An element the top layer shows, and its box. */
export interface TopLayerRect {
	readonly element: Element;
	readonly rect: Rect;
	/** Whether it makes everything under it inert, as a modal dialog does. */
	readonly modal: boolean;
}

/** The boxes of the elements the top layer shows, bottom first, `rowOffset` rows higher than they are laid out. */
export function topLayerRects(document: TuiDocument, rowOffset = 0): TopLayerRect[] {
	const stack = document.root[layoutSymbol].extras?.topLayer ?? [];
	const rects: TopLayerRect[] = [];
	for (const element of stack) {
		const { rect } = element[layoutSymbol];
		if (rect === EMPTY_RECT) continue;
		rects.push({
			element,
			rect: { x: rect.x, y: rect.y - rowOffset, width: rect.width, height: rect.height },
			modal: topLayerHooksOf(element).modal === true,
		});
	}
	return rects;
}

/** Releases what the frame laid out and no longer needs, see TextSweep, and sends the scroll events of its layout. */
export function endDocumentFrame(document: TuiDocument): void {
	document[textSweepSymbol].endFrame();
	resetFullMixTable();
	const { extras } = document.root[layoutSymbol];
	const scrolled = extras?.scrolledInLayout;
	if (!scrolled) return;
	extras.scrolledInLayout = undefined;
	for (const element of scrolled) dispatchEvent(element, new TuiEvent("scroll"));
}

/**
 * Lays the element out as the only child of a column `width` columns wide (rounded down, and at least one) with no
 * height limit, paints it, and returns its rows as text with the escape codes that style it. A row ends at its last
 * cell that shows something. Lines of legacy components in it are passed on as the components rendered them, cut to
 * their boxes, and the command of each image it shows stands on the row of its top left cell, at that cell. The
 * layout of the document the element is in stays as it was.
 */
export function renderElementToAnsiLines(element: Element, width: number): string[] {
	if (element.hidden) return [];
	const columns = Math.max(1, Math.floor(width));
	return withTemporaryText(() =>
		withStandaloneLayout(element, columns, (rect) => {
			const buffer = new CellBuffer(columns, rect.height);
			const root = rootOf(element);
			const document = root[layoutSymbol].extras?.document;
			if (document) buffer.colors = document[cellColorsSymbol];
			const colorMode = hostOf(root)?.colorMode ?? "truecolor";
			const area = { x: 0, y: 0, width: columns, height: rect.height };
			const clip = intersect(rect, area);
			const componentLines: ComponentLine[][] = [];
			const images: ImagePlacement[] = [];
			paintElement(element, rect, clip, area, { buffer, cursor: null, images });
			collectComponentLines(element, rect, clip, area, componentLines);
			for (const { row, column, sequence } of images) {
				const line = { line: sequence, lineWidth: 0, boxStart: column, boxEnd: column };
				const lines = (componentLines[row] ??= []);
				lines.splice(lines.findLastIndex((other) => other.boxStart <= column) + 1, 0, line);
			}
			return Array.from({ length: rect.height }, (_, y) => serializeRow(buffer, y, componentLines[y], colorMode));
		}),
	);
}

function collectComponentLines(element: Element, rect: Rect, clip: Rect, bound: Rect, rows: ComponentLine[][]): void {
	if (element instanceof Box) {
		forEachVisibleChild(element, rect, clip, bound, collectComponentLines, rows);
		return;
	}
	if (!(element instanceof AnsiComponentElement) || clip.width <= 0) return;
	const { lines, lineOffset } = element[renderedSymbol];
	const clipped = clip.x !== rect.x || clip.width !== rect.width;
	const start = clip.x - rect.x;
	const boxStart = clip.x;
	const boxEnd = clip.x + clip.width;
	for (let y = clip.y; y < clip.y + clip.height; y++) {
		let line = lines[lineOffset + y - rect.y];
		if (!line || (clipped && isImageLine(line))) continue;
		let lineWidth: number;
		if (start > 0) {
			const gap = Math.max(0, sliceWithWidth(line, 0, start).width - start);
			const sliced = sliceWithWidth(line, start + gap, clip.width - gap, true);
			if (gap === 0 && !sliced.text) continue;
			line = " ".repeat(gap) + sliced.text;
			lineWidth = gap + sliced.width;
		} else {
			lineWidth = visibleWidth(line);
			if (lineWidth > clip.width) {
				const sliced = sliceWithWidth(line, 0, clip.width, true);
				line = sliced.text;
				lineWidth = sliced.width;
			}
		}
		(rows[y] ??= []).push({ line, lineWidth, boxStart, boxEnd });
	}
}

function serializeRow(
	buffer: CellBuffer,
	y: number,
	componentLines: readonly ComponentLine[] = [],
	colorMode: TerminalColorMode = "truecolor",
): string {
	const shown = shownWidth(buffer, y);
	let row = "";
	let column = 0;
	for (const [index, { line, lineWidth, boxStart, boxEnd }] of componentLines.entries()) {
		row += serializeCells(buffer, y, column, boxStart, colorMode) + line;
		column = boxEnd;
		const rowGoesOn = index < componentLines.length - 1 || shown > boxEnd;
		if (rowGoesOn) row += " ".repeat(boxEnd - boxStart - lineWidth) + SEGMENT_RESET;
	}
	return row + serializeCells(buffer, y, column, shown, colorMode);
}

/**
 * Paints the element placed at `rect`, inside `clip`, the part of the screen it shows in. `bound` is the part its
 * absolutely positioned descendants can show in, outside the element too: see forEachVisibleChild.
 */
function paintElement(element: Element, rect: Rect, clip: Rect, bound: Rect, frame: Frame): void {
	const shows = !isEmpty(clip);
	if (element instanceof Box) {
		if (!shows && !overflows(element)) return;
		const { style } = element[layoutSymbol];
		const { buffer } = frame;
		const { opacity = 1 } = style;
		const covered = opacity < 1 ? coveredCells(buffer, overflows(element) ? bound : clip) : undefined;
		if (shows && style.backgroundColor !== undefined) {
			buffer.paintBackground(cellColor(style.backgroundColor), clip, element);
		}
		if (shows) paintBorder(style, rect, clip, buffer, element);
		forEachVisibleChild(element, rect, clip, bound, paintElement, frame);
		if (shows && element instanceof ScrollView) {
			paintScrollbars(element, rect, clip, buffer, element[scrollMetricsSymbol].dragged);
		}
		if (covered) fadeOver(buffer, covered, Math.max(0, opacity));
	} else if (shows && frame.topLayer && element instanceof AnsiComponentElement) {
		const context = paintContext(element, rect, clip, frame);
		const { lines, lineOffset } = element[renderedSymbol];
		for (let y = 0; y < context.height && lineOffset + y < lines.length; y++) {
			const cells = parseAnsiLine(lines[lineOffset + y]!, context.width);
			if (cells.width > 0) context.writeLine(cells, 0, y);
			if (cells.cursorColumn !== null) context.setHardwareCursor(cells.cursorColumn, y);
		}
	} else if (shows) {
		const { style } = element[layoutSymbol];
		const { buffer } = frame;
		const { opacity = 1 } = style;
		const covered = opacity < 1 ? coveredCells(buffer, clip) : undefined;
		if (element instanceof TextControl) paintBorder(style, rect, clip, buffer, element);
		canvasHooksOf(element)?.paint(paintContext(element, rect, clip, frame));
		if (element instanceof TextArea && isScrollableElement(element)) {
			paintScrollbars(element, rect, clip, buffer, element[scrollMetricsSymbol].dragged);
		}
		if (covered) fadeOver(buffer, covered, Math.max(0, opacity));
	}
}

function isEmpty(rect: Rect): boolean {
	return rect.width <= 0 || rect.height <= 0;
}

const CORNERS = {
	solid: { topLeft: "┌", topRight: "┐", bottomLeft: "└", bottomRight: "┘" },
	rounded: { topLeft: "╭", topRight: "╮", bottomLeft: "╰", bottomRight: "╯" },
} as const;

/** Paints the sides a box draws; a corner goes with its top or bottom side and needs the side next to it too. */
function paintBorder(style: BaseBoxStyle, rect: Rect, clip: Rect, buffer: CellBuffer, painter: Element): void {
	const borders = bordersOf(style);
	if (borders.top + borders.right + borders.bottom + borders.left === 0) return;
	const color = style.borderColor;
	const corners = CORNERS[style.borderStyle === "rounded" ? "rounded" : "solid"];
	const clipEnd = clip.x + clip.width;
	const bottom = rect.y + rect.height - 1;
	const sideTop = rect.y + borders.top;
	const sideEnd = rect.y + rect.height - borders.bottom;
	const edge = (left: string, right: string): string =>
		(borders.left ? left : "─") +
		"─".repeat(Math.max(0, rect.width - 2)) +
		(borders.right && rect.width > 1 ? right : "─");
	if (borders.top) {
		const line = cellLine(edge(corners.topLeft, corners.topRight), cellColor(style.borderTopColor ?? color), TRANSPARENT);
		paintEdge(buffer, line, rect.x, rect.y, clip, painter);
	}
	// On a box too short for both, the top side shows.
	if (borders.bottom && bottom >= rect.y + borders.top) {
		const line = cellLine(
			edge(corners.bottomLeft, corners.bottomRight),
			cellColor(style.borderBottomColor ?? color),
			TRANSPARENT,
		);
		paintEdge(buffer, line, rect.x, bottom, clip, painter);
	}
	const left = cellLine("│", cellColor(style.borderLeftColor ?? color), TRANSPARENT);
	const right = cellLine("│", cellColor(style.borderRightColor ?? color), TRANSPARENT);
	for (let y = Math.max(sideTop, clip.y); y < Math.min(sideEnd, clip.y + clip.height); y++) {
		if (borders.left) buffer.writeLine(left, rect.x, y, clip.x, clipEnd, painter);
		if (borders.right) buffer.writeLine(right, rect.x + rect.width - 1, y, clip.x, clipEnd, painter);
	}
}

function paintEdge(buffer: CellBuffer, line: ParsedLine, x: number, y: number, clip: Rect, painter: Element): void {
	if (y >= clip.y && y < clip.y + clip.height) buffer.writeLine(line, x, y, clip.x, clip.x + clip.width, painter);
}

/**
 * Visits the children of a box placed at `rect` that show in `clip`, the part of the screen the box shows in, in tree
 * order, with the screen rect each one is placed at, the part of the screen it shows in, and the part its absolutely
 * positioned descendants can show in, its bound. A child in flow shows inside the box's content box, and so do its
 * descendants. An absolutely positioned child of a ScrollView or of an element in the top layer shows inside the box's
 * padding box; one of another box shows inside the bound of the box, so it can show outside the box, as can a box with
 * such children: these are visited while their bound shows, even when their own rect does not.
 */
export function forEachVisibleChild<T>(
	box: Box,
	rect: Rect,
	clip: Rect,
	bound: Rect,
	visit: (child: Element, rect: Rect, clip: Rect, bound: Rect, state: T, index: number) => void,
	state: T,
): void {
	const { children, style } = box[layoutSymbol];
	if (children.length === 0) return;
	const content = contentFrame(box, rect, clip);
	const visible = content.clip;
	if (hasDisplacedChildren(box)) {
		const outside = absoluteBound(box, rect, clip, bound);
		for (const [index, child] of children.entries()) {
			const node = child[layoutSymbol];
			if (node.rect === EMPTY_RECT || !node.placedByParent) continue;
			const childBound = node.absolute ? outside : visible;
			const childScreen = childScreenRect(content, node);
			const childClip = intersect(childBound, childScreen);
			if (!isEmpty(childClip) || (overflows(child) && !isEmpty(childBound))) {
				visit(child, childScreen, childClip, childBound, state, index);
			}
		}
		return;
	}
	if (isEmpty(visible)) return;
	const column = style.flexDirection !== "row";
	const top = visible.y - content.y;
	const bottom = top + visible.height;
	let index = column && children.length >= MANY_CHILDREN ? firstVisibleChild(children, top) : 0;
	for (; index < children.length; index++) {
		const child = children[index]!;
		const node = child[layoutSymbol];
		if (node.rect === EMPTY_RECT || !node.inFlow) continue;
		if (column && node.rect.y >= bottom) break;
		const childScreen = screenRect(content, node.rect);
		const childClip = intersect(visible, childScreen);
		if (childClip.width > 0 && childClip.height > 0) visit(child, childScreen, childClip, visible, state, index);
	}
}

/** Where the absolutely positioned children of a box placed at `rect` can show; see forEachVisibleChild. */
function absoluteBound(box: Box, rect: Rect, clip: Rect, bound: Rect): Rect {
	return overflows(box) ? bound : intersect(clip, paddingBox(box, rect));
}

/** A placed element, and the parts of the screen it and its absolutely positioned descendants show in. */
export interface Placement {
	readonly element: Element;
	readonly rect: Rect;
	readonly clip: Rect;
	readonly bound: Rect;
}

/** Where a child of a box placed at `rect` shows; see forEachVisibleChild. */
export function placeChild(box: Box, rect: Rect, clip: Rect, bound: Rect, child: Element): Placement {
	const content = contentFrame(box, rect, clip);
	const node = child[layoutSymbol];
	const childBound = node.absolute ? absoluteBound(box, rect, clip, bound) : content.clip;
	const childRect = childScreenRect(content, node);
	return { element: child, rect: childRect, clip: intersect(childBound, childRect), bound: childBound };
}

type ChildTakesPointer = (child: Element, parentTakesPointer: boolean) => boolean;

const byPointerEvents: ChildTakesPointer = (child, parentTakesPointer) =>
	takesPointerBy(child[layoutSymbol].style.pointerEvents, parentTakesPointer);
const inFlow: ChildTakesPointer = (child, parentInFlow) => parentInFlow && child[layoutSymbol].inFlow;

export function elementInFlowAt(
	element: Element,
	rect: Rect,
	clip: Rect,
	bound: Rect,
	x: number,
	y: number,
	opaque?: (element: Element) => boolean,
): Placement | undefined {
	return deepestAt(element, rect, clip, bound, x, y, opaque, inFlow, true);
}

export function pointerTargetAt(
	element: Element,
	rect: Rect,
	clip: Rect,
	bound: Rect,
	x: number,
	y: number,
	opaque?: (element: Element) => boolean,
): Placement | undefined {
	return deepestAt(element, rect, clip, bound, x, y, opaque, byPointerEvents, takesPointer(element));
}

function deepestAt(
	element: Element,
	rect: Rect,
	clip: Rect,
	bound: Rect,
	x: number,
	y: number,
	opaque: ((element: Element) => boolean) | undefined,
	childTakesPointer: ChildTakesPointer,
	elementTakesPointer: boolean,
): Placement | undefined {
	const shows = containsCell(clip, x, y);
	if (element instanceof Box && (shows || overflows(element))) {
		const hit = childAt(element, rect, clip, bound, x, y, opaque, childTakesPointer, elementTakesPointer);
		if (hit) return hit;
	}
	return shows && takesPointerAt(element, elementTakesPointer, rect, x, y) ? { element, rect, clip, bound } : undefined;
}

function takesPointerAt(element: Element, elementTakesPointer: boolean, rect: Rect, x: number, y: number): boolean {
	return elementTakesPointer || (element instanceof TextBlock && spanAt(element, x - rect.x, y - rect.y) !== undefined);
}

function childAt(
	box: Box,
	rect: Rect,
	clip: Rect,
	bound: Rect,
	x: number,
	y: number,
	opaque: ((element: Element) => boolean) | undefined,
	childTakesPointer: ChildTakesPointer,
	boxTakesPointer: boolean,
): Placement | undefined {
	const { children, style } = box[layoutSymbol];
	if (children.length === 0) return undefined;
	const content = contentFrame(box, rect, clip);
	if (hasDisplacedChildren(box)) {
		const outside = absoluteBound(box, rect, clip, bound);
		for (let index = children.length - 1; index >= 0; index--) {
			const child = children[index]!;
			const node = child[layoutSymbol];
			if (node.rect === EMPTY_RECT || !node.placedByParent) continue;
			const childBound = node.absolute ? outside : content.clip;
			const childRect = childScreenRect(content, node);
			const childClip = intersect(childBound, childRect);
			const hit = hitChild(child, childRect, childClip, childBound, x, y, opaque, childTakesPointer, boxTakesPointer);
			if (hit) return hit;
		}
		return undefined;
	}
	if (!containsCell(content.clip, x, y)) return undefined;
	const column = style.flexDirection !== "row";
	let index = column && children.length >= MANY_CHILDREN ? firstVisibleChild(children, y - content.y) : 0;
	for (; index < children.length; index++) {
		const child = children[index]!;
		const node = child[layoutSymbol];
		if (node.rect === EMPTY_RECT || !node.inFlow) continue;
		const childRect = screenRect(content, node.rect);
		if (column && childRect.y > y) break;
		if (containsCell(childRect, x, y)) {
			const childClip = intersect(content.clip, childRect);
			return hitChild(child, childRect, childClip, content.clip, x, y, opaque, childTakesPointer, boxTakesPointer);
		}
	}
	return undefined;
}

function hitChild(
	child: Element,
	rect: Rect,
	clip: Rect,
	bound: Rect,
	x: number,
	y: number,
	opaque: ((element: Element) => boolean) | undefined,
	childTakesPointer: ChildTakesPointer,
	parentTakesPointer: boolean,
): Placement | undefined {
	const takes = childTakesPointer(child, parentTakesPointer);
	if (!opaque?.(child)) return deepestAt(child, rect, clip, bound, x, y, opaque, childTakesPointer, takes);
	return takes && containsCell(clip, x, y) ? { element: child, rect, clip, bound } : undefined;
}

function containsCell(rect: Rect, x: number, y: number): boolean {
	return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

/** The box inside the border of a box placed at `rect`, which ScrollViews clip absolutely positioned children to. */
export function paddingBox(box: Box, rect: Rect): Rect {
	const borders = bordersOf(box[layoutSymbol].style);
	return {
		x: rect.x + borders.left,
		y: rect.y + borders.top,
		width: Math.max(0, rect.width - borders.left - borders.right),
		height: Math.max(0, rect.height - borders.top - borders.bottom),
	};
}

/** The first child of a column that reaches past `top`, or an earlier one whose siblings are not all laid out. */
export function firstVisibleChild(children: readonly Element[], top: number): number {
	let low = 0;
	let high = children.length - 1;
	while (low < high) {
		const middle = (low + high) >>> 1;
		const bottom = bottomAt(children, middle, low);
		if (bottom === undefined) return low;
		if (bottom > top) high = middle;
		else low = middle + 1;
	}
	return low;
}

/** The bottom of the last child up to `index` that is laid out, looking back no further than `from`. */
function bottomAt(children: readonly Element[], index: number, from: number): number | undefined {
	for (let at = index; at >= from; at--) {
		const node = children[at]![layoutSymbol];
		if (node.rect !== EMPTY_RECT && node.inFlow) return node.rect.y + node.rect.height;
	}
	return undefined;
}

function paintContext(element: Element, rect: Rect, clip: Rect, frame: Frame): PaintContext {
	const { buffer } = frame;
	const visible = { x: clip.x - rect.x, y: clip.y - rect.y, width: clip.width, height: clip.height };
	return {
		width: rect.width,
		height: rect.height,
		visible,
		writeLine(line, x, y) {
			const row = rect.y + y;
			if (row < clip.y || row >= clip.y + clip.height) return;
			buffer.writeLine(line, rect.x + x, row, clip.x, clip.x + clip.width, element);
		},
		setHardwareCursor(x, y) {
			const col = rect.x + x;
			const row = rect.y + y;
			if (col < clip.x || col >= clip.x + clip.width || row < clip.y || row >= clip.y + clip.height) return;
			const current = frame.cursor;
			if (current === null || row > current.row || (row === current.row && col < current.col)) {
				frame.cursor = { row, col };
			}
		},
		placeImage(area, sequence) {
			const shown = intersect(area, visible);
			if (shown.width === 0 || shown.height === 0) return;
			const covers = { x: rect.x + shown.x, y: rect.y + shown.y, width: shown.width, height: shown.height };
			frame.images.push({ row: covers.y, column: covers.x, sequence: sequence(shown), covers });
		},
	};
}
