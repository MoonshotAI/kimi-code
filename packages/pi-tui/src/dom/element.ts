import type { TextAttributes } from "../colors.ts";
import type { StyleColor } from "./color.ts";
import type { StackSizing } from "../components/stack.ts";
import type { ParsedLine } from "./ansi-line.ts";
import type { DocumentHost } from "./document.ts";
import {
	addListener,
	dispatch,
	type ElementEventMap,
	type ListenerOptions,
	type Listeners,
	removeListener,
	TuiEvent,
	TuiFocusEvent,
} from "./events.ts";

export interface Rect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

/**
 * A class of its own, since object literals with the same keys share a hidden class with whatever other code builds
 * them: once one of those stores a fraction, V8 keeps that field of all of them in heap numbers.
 */
export class PlacedRect implements Rect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;

	constructor(x: number, y: number, width: number, height: number) {
		this.x = x;
		this.y = y;
		this.width = width;
		this.height = height;
	}
}

export const EMPTY_RECT: Rect = new PlacedRect(0, 0, 0, 0);

/** How an element is sized and placed as a child of a Box. */
export interface FlexItemStyle {
	/**
	 * The element's width, padding and border included. In a row it is the flex basis when flexBasis is not a
	 * number; in a column the element takes it instead of the column's content width.
	 */
	width?: number;
	/**
	 * The element's height, padding and border included. In a column it is the flex basis when flexBasis is not a
	 * number; in a row the element takes it instead of stretching to the row's height.
	 */
	height?: number;
	flexGrow?: number;
	flexShrink?: number;
	flexBasis?: number | "auto";
	/** Width limits apply to children of a row, height limits to children of a column. */
	minWidth?: number;
	maxWidth?: number;
	minHeight?: number;
	maxHeight?: number;
	/**
	 * Every element is positioned as an element with CSS position: relative is, so it is the containing block of its
	 * absolutely positioned children.
	 *
	 * "relative", the default, keeps the element in its parent's flow. Its insets move it from its place there, which
	 * stays taken: it paints, takes the pointer and is selected where they move it to. When both insets of an axis are
	 * set, top or left moves it.
	 *
	 * "absolute" takes the element out of its parent's flow, so it takes no room there, and places it by its insets from
	 * the parent's padding box. With both insets of an axis set, it stretches between them, unless it sets its size on
	 * that axis, and then top or left places it. On an axis without insets, it goes at the start of the parent's content
	 * box, or, across the parent's flexDirection, where the parent's alignItems puts it, with "stretch" at the start. It
	 * can paint over the parent's border and outside the parent, unless the parent is a ScrollView, a Dialog or a
	 * Popover, which clip it to their padding box, as overflow: auto does.
	 *
	 * Children paint in tree order, a later one over an earlier one, and the pointer hits a later one first.
	 *
	 * Unlike CSS:
	 * - A Box clips its children in flow, wherever their insets move them, to its content box.
	 * - A ScrollView shows its content only inside its padding, where CSS scrolls content into the padding.
	 * - Neither absolutely positioned descendants nor the offsets of relatively positioned ones count toward a
	 *   ScrollView's scrollWidth or scrollHeight, so what they put past the end of its content cannot be scrolled to.
	 * - An absolutely positioned element without a width or both horizontal insets is as wide as its widest line, where
	 *   CSS wraps its text to the room the parent leaves it.
	 */
	position?: "relative" | "absolute";
	/** Rows from the top of the parent's padding box for "absolute", or to move down for "relative". */
	top?: number;
	/** Columns from the right of the parent's padding box for "absolute", or to move left for "relative". */
	right?: number;
	/** Rows from the bottom of the parent's padding box for "absolute", or to move up for "relative". */
	bottom?: number;
	/** Columns from the left of the parent's padding box for "absolute", or to move right for "relative". */
	left?: number;
}

export interface BoxStyle extends FlexItemStyle {
	flexDirection?: "column" | "row";
	gap?: number;
	/**
	 * Where children of a row sit across it. Children of a column span its content width unless they set a width. An
	 * absolutely positioned child without insets across the box, in a row or a column, sits where alignItems puts it,
	 * with "stretch" at the start.
	 */
	alignItems?: "stretch" | "start" | "center" | "end";
	paddingTop?: number;
	paddingRight?: number;
	paddingBottom?: number;
	paddingLeft?: number;
	/**
	 * Draws a border one cell wide around the box, inside its width and height, as a CSS border does: "solid" with
	 * ┌─┐ corners, "rounded" with ╭─╮ corners. Setting it clears the styles the sides set, as the CSS shorthand does.
	 */
	borderStyle?: "none" | "solid" | "rounded";
	/** The color of every side. Setting it clears the colors the sides set, as the CSS shorthand does. */
	borderColor?: StyleColor;
	/**
	 * The style of one side, which takes over from borderStyle for that side, as in CSS: "solid" draws it, and the
	 * content then starts inside it; "none" leaves it out. A corner is drawn only where both of its sides are, in the
	 * color of the top or bottom side, rounded when borderStyle is "rounded".
	 */
	borderTopStyle?: "none" | "solid";
	borderRightStyle?: "none" | "solid";
	borderBottomStyle?: "none" | "solid";
	borderLeftStyle?: "none" | "solid";
	/** The color of one side, which takes over from borderColor for that side. */
	borderTopColor?: StyleColor;
	borderRightColor?: StyleColor;
	borderBottomColor?: StyleColor;
	borderLeftColor?: StyleColor;
	/**
	 * How much of what the box paints shows, from 0 to 1, as CSS opacity: the rest is what was under it. What the box
	 * paints includes its descendants, and absolutely positioned ones that show outside it too. A terminal cannot blend,
	 * so each cell's colors are mixed with the background under it, and until the terminal reported its background the
	 * cells are made faint instead. Lines of an AnsiComponentElement and images in the box show in full.
	 */
	opacity?: number;
	/**
	 * "contain" works as CSS user-select: contain does: a selection started in the box cannot extend outside it, and
	 * one started outside it ends at its edge instead of in it, while one that extends across it includes its content.
	 * A drag that leaves the box keeps its end on the part of the box that shows.
	 */
	userSelect?: UserSelect;
	/** The terminal mouse pointer shape shown via OSC 22 while the pointer is over the element or its descendants. */
	cursor?: CursorStyle;
}

export type CursorStyle =
	| "default"
	| "pointer"
	| "text"
	| "ew-resize"
	| "ns-resize"
	| "grab"
	| "grabbing"
	| "not-allowed";

/**
 * Whether text can be selected, or whether a box bounds a selection. An element without a value takes the closest one
 * set around it, as in CSS, where a box set to "contain" passes on "text".
 *
 * Unlike CSS, a press or a drag end on "none" text inside selectable text goes to the nearest text, because a terminal
 * draws markers, fences and borders as text.
 */
export type UserSelect = "text" | "none" | "contain";

export interface Insets {
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
	readonly left: number;
}

/** The border cells on each side of a box: a side's own style, when set, decides that side. */
export function bordersOf(style: BoxStyle): Insets {
	const border = style.borderStyle === "solid" || style.borderStyle === "rounded" ? 1 : 0;
	return {
		top: sideBorder(style.borderTopStyle, border),
		right: sideBorder(style.borderRightStyle, border),
		bottom: sideBorder(style.borderBottomStyle, border),
		left: sideBorder(style.borderLeftStyle, border),
	};
}

function sideBorder(style: "none" | "solid" | undefined, border: number): number {
	return style === undefined ? border : style === "solid" ? 1 : 0;
}

/** The cells on each side of a box that its border and padding take. */
export function insetsOf(style: BoxStyle): Insets {
	const borders = bordersOf(style);
	return {
		top: (style.paddingTop ?? 0) + borders.top,
		right: (style.paddingRight ?? 0) + borders.right,
		bottom: (style.paddingBottom ?? 0) + borders.bottom,
		left: (style.paddingLeft ?? 0) + borders.left,
	};
}

/** How text looks. A span takes what its TextBlock and outer spans set, and overrides what it sets itself. */
export interface CharStyle extends TextAttributes {
	color?: StyleColor;
	backgroundColor?: StyleColor;
}

export interface TextBlockStyle extends FlexItemStyle, CharStyle {
	userSelect?: "text" | "none";
	cursor?: CursorStyle;
	/** "nowrap" keeps each line of the text on one row, cut at the right edge, as CSS text-wrap: nowrap does. */
	textWrap?: "wrap" | "nowrap";
	/** "ellipsis" ends a row cut at the right edge with …, as CSS text-overflow: ellipsis does. */
	textOverflow?: "clip" | "ellipsis";
}

export interface SpanStyle extends CharStyle {
	userSelect?: "text" | "none";
	cursor?: CursorStyle;
}

export interface PaintContext {
	readonly width: number;
	readonly height: number;
	readonly visible: Rect;
	writeLine(line: ParsedLine, x: number, y: number): void;
	setHardwareCursor(x: number, y: number): void;
	placeImage(area: Rect, sequence: (shown: Rect) => string): void;
}

export const layoutSymbol = Symbol("pi-tui.dom.layout");
export const hooksSymbol = Symbol("pi-tui.dom.hooks");

// Small integers rather than NaN or Infinity, which V8 would keep in a heap number of its own in every node.
export const NOT_MEASURED = -0x40000000;
export const NO_DIRTY_CHILD = 0x3fffffff;

export const NO_CHILDREN: readonly Element[] = Object.freeze([]);

export interface PointerCaptureController {
	readonly capturedElement: Element | undefined;
	setCapture(element: Element): void;
	releaseCapture(element: Element): void;
	handleRemovedFromDocument(): void;
}

export class LayoutExtras {
	/** Replaces the flex item style with a legacy stack entry, which components may change while they render. */
	sizing: StackSizing | undefined = undefined;
	host: DocumentHost | undefined = undefined;
	/**
	 * How layout learns that the element's layout changed. "reported": the element invalidates its layout itself.
	 * "polled": a leaf that cannot report it, an AnsiComponentElement that a bridge did not project or a CellCanvas
	 * without reportsLayoutChanges; each layout that may follow a change measures it again where its measurements are
	 * cached, and lays it out again, with its ancestors, when one of them changed. "volatile": an element a bridge
	 * projects a legacy component onto, laid out again on every frame without keeping a measurement; the bridge puts
	 * these only under one another or the document root, which layoutDocument places without measuring it, so no
	 * measurement cached on another element reads one.
	 */
	layoutChanges: "reported" | "polled" | "volatile" = "reported";
	/** Whether a descendant may be polled; set when one is inserted, and cleared by the layout that finds none. */
	containsPolled = false;
	/** How many children outside the top layer have position "absolute", which the box places by their insets. */
	absoluteChildren = 0;
	/**
	 * How many children outside the top layer can show away from their place in the flow, or outside their box, so that
	 * painting and hit testing look through all the children of the box: an absolutely positioned child, a child its
	 * insets move, and a box with absolutely positioned children that can show outside it.
	 */
	displacedChildren = 0;
	intrinsicWidthAt = NOT_MEASURED;
	intrinsicWidth = 0;
	/**
	 * Text that a copy puts before the box's text, when the selection takes that text from its start and also takes
	 * text from outside the box.
	 */
	copyPrefix: string | undefined = undefined;
	listeners: Listeners | undefined = undefined;
	/** On a document root: the elements shown in its top layer, the last shown on top. */
	topLayer: Element[] | undefined = undefined;
	/** On a document root: the element that currently holds keyboard focus. */
	activeElement: Element | null = null;
	/** On a document root: the pointer state machine that owns pointer capture for this document. */
	pointerCapture: PointerCaptureController | undefined = undefined;
	/** On a document root: the last scrollIntoView() call on an element that was not laid out yet. */
	scrollRequest:
		| { readonly element: Element; readonly block: ScrollLogicalPosition; readonly inline: ScrollLogicalPosition }
		| undefined = undefined;
}

const HIDDEN = 1;
const INLINE = 2;
const DIRTY = 4;
const TOP_LAYER = 8;
const ABSOLUTE = 16;
const INSET = 32;
const FOCUSABLE = 64;
const AUTO_FOCUS = 128;

export class LayoutNode {
	parent: Element | null = null;
	children: readonly Element[] = NO_CHILDREN;
	readonly style: ScrollStyle & CharStyle & Pick<TextBlockStyle, "textWrap" | "textOverflow"> = {};
	/** Relative to the parent's top left corner, as if the parent did not scroll; EMPTY_RECT while not laid out. */
	rect: Rect = EMPTY_RECT;
	/**
	 * The first child to lay out again: the first one that changed or that a change to the element added or moved, or
	 * one that asked, when it was placed, to be laid out again on the next frame. The children before it kept their
	 * layout since the element was last laid out.
	 */
	firstDirtyChild = NO_DIRTY_CHILD;
	/** Inner width at which the children were last placed at their natural heights in a column, or -1. */
	flowWidth = -1;
	naturalHeightAt = NOT_MEASURED;
	naturalHeight = 0;
	extras: LayoutExtras | null = null;
	private flags = DIRTY;

	get hidden(): boolean {
		return (this.flags & HIDDEN) !== 0;
	}

	set hidden(hidden: boolean) {
		this.flags = hidden ? this.flags | HIDDEN : this.flags & ~HIDDEN;
	}

	get inline(): boolean {
		return (this.flags & INLINE) !== 0;
	}

	set inline(inline: boolean) {
		this.flags = inline ? this.flags | INLINE : this.flags & ~INLINE;
	}

	/**
	 * An element the document lays out and paints in its top layer while it is shown there, as a browser does a
	 * popover: its parent leaves it out of its own layout, painting and hit testing, and its rect is in the viewport.
	 */
	get topLayer(): boolean {
		return (this.flags & TOP_LAYER) !== 0;
	}

	set topLayer(topLayer: boolean) {
		this.flags = topLayer ? this.flags | TOP_LAYER : this.flags & ~TOP_LAYER;
	}

	/** Whether style.position is "absolute", which the parent counts in its absoluteChildren. */
	get absolute(): boolean {
		return (this.flags & ABSOLUTE) !== 0;
	}

	set absolute(absolute: boolean) {
		this.flags = absolute ? this.flags | ABSOLUTE : this.flags & ~ABSOLUTE;
	}

	/** Whether the style sets top, right, bottom or left. */
	get inset(): boolean {
		return (this.flags & INSET) !== 0;
	}

	set inset(inset: boolean) {
		this.flags = inset ? this.flags | INSET : this.flags & ~INSET;
	}

	/** Whether the parent lays the element out among its other children. */
	get inFlow(): boolean {
		return (this.flags & (HIDDEN | TOP_LAYER | ABSOLUTE)) === 0;
	}

	/** Whether the parent places the element by its insets from the parent's padding box, out of its flow. */
	get placedAbsolutely(): boolean {
		return (this.flags & (HIDDEN | TOP_LAYER | ABSOLUTE)) === ABSOLUTE;
	}

	/** Whether the parent places, paints and hit tests the element, which is neither hidden nor in the top layer. */
	get placedByParent(): boolean {
		return (this.flags & (HIDDEN | TOP_LAYER)) === 0;
	}

	/** The columns the insets of an element in flow move it right by, from where its parent placed it. */
	get shiftX(): number {
		if ((this.flags & (TOP_LAYER | ABSOLUTE | INSET)) !== INSET) return 0;
		const { left, right } = this.style;
		return left ?? (right === undefined ? 0 : -right);
	}

	/** The rows the insets of an element in flow move it down by, from where its parent placed it. */
	get shiftY(): number {
		if ((this.flags & (TOP_LAYER | ABSOLUTE | INSET)) !== INSET) return 0;
		const { top, bottom } = this.style;
		return top ?? (bottom === undefined ? 0 : -bottom);
	}

	/** The element or a descendant changed since the element was last laid out. */
	get dirty(): boolean {
		return (this.flags & DIRTY) !== 0;
	}

	set dirty(dirty: boolean) {
		this.flags = dirty ? this.flags | DIRTY : this.flags & ~DIRTY;
	}

	get focusable(): boolean {
		return (this.flags & FOCUSABLE) !== 0;
	}

	set focusable(focusable: boolean) {
		this.flags = focusable ? this.flags | FOCUSABLE : this.flags & ~FOCUSABLE;
	}

	get autoFocus(): boolean {
		return (this.flags & AUTO_FOCUS) !== 0;
	}

	set autoFocus(autoFocus: boolean) {
		this.flags = autoFocus ? this.flags | AUTO_FOCUS : this.flags & ~AUTO_FOCUS;
	}
}

export function ensureExtras(node: LayoutNode): LayoutExtras {
	node.extras ??= new LayoutExtras();
	return node.extras;
}

/**
 * Whether absolutely positioned children of the element can show outside it: it has some, and it is neither a
 * ScrollView nor in the top layer, which clip them to their padding box.
 */
export function overflows(element: Element): boolean {
	const node = element[layoutSymbol];
	return (node.extras?.absoluteChildren ?? 0) > 0 && !node.topLayer && !(element instanceof ScrollView);
}

/** Whether a child of the box can show away from its place in the flow, or outside its box; see displacedChildren. */
export function hasDisplacedChildren(box: Element): boolean {
	return (box[layoutSymbol].extras?.displacedChildren ?? 0) > 0;
}

const ABSOLUTE_CHILD = 1;
const DISPLACED_CHILD = 2;

/** Which counts of its parent the element is in: ABSOLUTE_CHILD and DISPLACED_CHILD bits. */
function childKinds(element: Element): number {
	const node = element[layoutSymbol];
	if (node.topLayer) return 0;
	if (node.absolute) return ABSOLUTE_CHILD | DISPLACED_CHILD;
	return node.inset || overflows(element) ? DISPLACED_CHILD : 0;
}

/** Moves a child of the box from the counts of its `from` kinds to those of its `to` kinds. */
function recount(box: Element, from: number, to: number): void {
	if (from === to) return;
	const before = childKinds(box);
	const node = box[layoutSymbol];
	const extras = ensureExtras(node);
	extras.absoluteChildren += Number((to & ABSOLUTE_CHILD) !== 0) - Number((from & ABSOLUTE_CHILD) !== 0);
	extras.displacedChildren += Number((to & DISPLACED_CHILD) !== 0) - Number((from & DISPLACED_CHILD) !== 0);
	if (node.parent) recount(node.parent, before, childKinds(box));
}

/** Counts the children of the box again, for a caller that put them in its array itself. */
export function recountChildren(box: Box): void {
	const node = box[layoutSymbol];
	let absolute = 0;
	let displaced = 0;
	for (const child of node.children) {
		const kinds = childKinds(child);
		if ((kinds & ABSOLUTE_CHILD) !== 0) absolute++;
		if ((kinds & DISPLACED_CHILD) !== 0) displaced++;
	}
	const { extras } = node;
	if (absolute === (extras?.absoluteChildren ?? 0) && displaced === (extras?.displacedChildren ?? 0)) return;
	const before = childKinds(box);
	const counted = ensureExtras(node);
	counted.absoluteChildren = absolute;
	counted.displacedChildren = displaced;
	if (node.parent) recount(node.parent, before, childKinds(box));
}

export interface LayoutHooks {
	beforeLayout?(rect: Rect): void;
}

export interface CanvasHooks extends LayoutHooks {
	measureWidth(width: number): number;
	measureHeight(width: number): number;
	paint(context: PaintContext): void;
	/** Called before a polled leaf is measured again, since what it measures may have changed. */
	beforePoll?(): void;
}

export interface BoxHooks extends LayoutHooks {
	naturalHeight?(width: number): number;
	intrinsicWidth?(width: number): number;
	placesInFlow?(): boolean;
	clipsAtRect?(): boolean;
}

export interface ScrollHooks extends BoxHooks {
	contentWidth(width: number): number;
	afterLayout(contentHeight: number, viewportHeight: number): void;
	placeChildren?(width: number, height: number, left: number, top: number): void;
}

export type SavedFocus =
	| { readonly kind: "element"; readonly element: Element; readonly fallback?: (() => void) | undefined }
	| { readonly kind: "host"; readonly restore: () => void }
	| { readonly kind: "none" };

export interface TopLayerHooks extends BoxHooks {
	/** Whether the element makes everything under it inert and fades it while it shows, as a modal dialog does. */
	readonly modal?: boolean;
	/** Whether pointer hit testing skips this layer so clicks and text selection pass through transient toasts. */
	readonly ignoresPointer?: boolean;
	/** Where the element goes in a viewport of `columns` by `rows`, or undefined when it does not show this frame. */
	placeInTopLayer(columns: number, rows: number): Rect | undefined;
	/**
	 * Called after the element left its document and was taken out of the top layer, to close it without sending
	 * events, as a browser does.
	 */
	leaveTopLayer(): void;
	/** The focus snapshot saved when the layer was shown, if any. */
	savedFocus?(): SavedFocus;
	/** Updates a saved focus target pointing into `closingLayer` when `closingLayer` closes underneath this layer. */
	retargetSavedFocus?(closingLayer: Element, fallback: SavedFocus): void;
}

export function createDocumentRoot(host: DocumentHost): Box {
	const root = new Box();
	ensureExtras(root[layoutSymbol]).host = host;
	return root;
}

export function hostOf(element: Element): DocumentHost | undefined {
	return rootOf(element)[layoutSymbol].extras?.host;
}

export function rootOf(element: Element): Element {
	let top = element;
	for (let parent = element.parent; parent; parent = parent.parent) top = parent;
	return top;
}

/** The elements shown in the top layer of the document whose root is `root`, the last one on top. */
export function topLayerOf(root: Element): Element[] {
	const extras = ensureExtras(root[layoutSymbol]);
	extras.topLayer ??= [];
	return extras.topLayer;
}

/**
 * Whether the element and its ancestors are shown: in a document, none of them hidden, and none above it a top-layer
 * element that is not shown.
 */
export function rendered(element: Element): boolean {
	let top = element;
	for (let current: Element | null = element; current; current = current.parent) {
		if (current.hidden) return false;
		if (current !== element && current[layoutSymbol].topLayer && !inTopLayer(current)) return false;
		top = current;
	}
	return top[layoutSymbol].extras?.host !== undefined;
}

function inTopLayer(element: Element): boolean {
	return rootOf(element)[layoutSymbol].extras?.topLayer?.includes(element) === true;
}

export function nearestTopLayerOf(element: Element): Element | undefined {
	for (let current: Element | null = element; current; current = current.parent) {
		if (current[layoutSymbol].topLayer) return current;
	}
	return undefined;
}

export function topModalOf(root: Element): Element | undefined {
	const stack = root[layoutSymbol].extras?.topLayer;
	if (!stack) return undefined;
	for (let index = stack.length - 1; index >= 0; index--) {
		const element = stack[index]!;
		if ((element[hooksSymbol] as TopLayerHooks | undefined)?.modal === true && rendered(element)) return element;
	}
	return undefined;
}

/** Whether `element` is focusable, shown in a document, and not inside an inert subtree below a modal dialog. */
export function canFocusElement(element: Element): boolean {
	if (!element[layoutSymbol].focusable) return false;
	let root = element;
	let nearestLayer: Element | undefined;
	for (let current: Element | null = element; current; current = current.parent) {
		const node = current[layoutSymbol];
		if (node.hidden) return false;
		if (node.topLayer) {
			nearestLayer ??= current;
			if (!inTopLayer(current)) return false;
		}
		root = current;
	}
	const extras = root[layoutSymbol].extras;
	if (!extras?.host) return false;
	const stack = extras.topLayer;
	if (!stack || stack.length === 0) return true;
	let topModalIndex = -1;
	for (let index = stack.length - 1; index >= 0; index--) {
		const layer = stack[index]!;
		if ((layer[hooksSymbol] as TopLayerHooks | undefined)?.modal === true && rendered(layer)) {
			topModalIndex = index;
			break;
		}
	}
	if (topModalIndex < 0) return true;
	if (!nearestLayer) return false;
	return stack.indexOf(nearestLayer) >= topModalIndex;
}

export function clearActiveElement(root: Element, fireEvents = false): void {
	const extras = root[layoutSymbol].extras;
	const previous = extras?.activeElement ?? null;
	if (!extras || previous === null) return;
	extras.activeElement = null;
	extras.host?.onDomFocusChange?.(null);
	extras.host?.requestRender();
	if (fireEvents) {
		dispatchEvent(previous, new TuiFocusEvent("blur", null), false);
		dispatchEvent(previous, new TuiFocusEvent("focusout", null), true);
	}
}

export function findInitialFocus(container: Element, requireAutoFocus: boolean): Element | undefined {
	let firstFocusable: Element | undefined;
	const visit = (parent: Element): Element | undefined => {
		for (const child of parent[layoutSymbol].children) {
			const node = child[layoutSymbol];
			if (node.hidden || node.topLayer) continue;
			if (node.focusable) {
				if (node.autoFocus) return child;
				if (!requireAutoFocus && !firstFocusable) firstFocusable = child;
			}
			const found = visit(child);
			if (found) return found;
		}
		return undefined;
	};
	return visit(container) ?? firstFocusable;
}

export function captureFocusSnapshot(root: Element): SavedFocus {
	const extras = root[layoutSymbol].extras;
	const restore = extras?.host?.captureLegacyFocus?.();
	if (extras?.activeElement) return { kind: "element", element: extras.activeElement, fallback: restore };
	return restore ? { kind: "host", restore } : { kind: "none" };
}

export function retargetTopLayerFocus(root: Element, closingLayer: Element, fallback: SavedFocus): void {
	const stack = root[layoutSymbol].extras?.topLayer;
	if (!stack) return;
	for (const element of stack) {
		if (element !== closingLayer) {
			(element[hooksSymbol] as TopLayerHooks | undefined)?.retargetSavedFocus?.(closingLayer, fallback);
		}
	}
}

export function restoreFocusSnapshot(root: Element, saved: SavedFocus): void {
	clearActiveElement(root, true);
	if (saved.kind === "element") {
		if (canFocusElement(saved.element)) {
			saved.element.focus();
			return;
		}
		if (saved.fallback && topModalOf(root) === undefined) {
			saved.fallback();
			return;
		}
	}
	if (saved.kind === "host" && topModalOf(root) === undefined) {
		saved.restore();
		return;
	}
	const remainingModal = topModalOf(root);
	if (remainingModal) (findInitialFocus(remainingModal, false) ?? remainingModal).focus();
}

/** Takes the elements that are no longer in the document out of its top layer, focus, and pointer capture. */
export function leaveTopLayerIfRemoved(root: Element): void {
	const extras = root[layoutSymbol].extras;
	const stack = extras?.topLayer;
	if (stack && stack.length > 0) {
		for (const element of stack.slice()) {
			if (rootOf(element) === root) continue;
			const hooks = element[hooksSymbol] as TopLayerHooks;
			const fallback = hooks.savedFocus?.() ?? { kind: "none" };
			retargetTopLayerFocus(root, element, fallback);
			const index = stack.indexOf(element);
			if (index >= 0) stack.splice(index, 1);
			hooks.leaveTopLayer();
		}
	}
	const active = extras?.activeElement ?? null;
	if (active !== null && !canFocusElement(active)) clearActiveElement(root, true);
	extras?.pointerCapture?.handleRemovedFromDocument();
}

/** Sends the event to the target and its ancestors; returns false when a listener cancelled it. */
export function dispatchEvent(target: Element, event: TuiEvent<unknown, unknown>, bubbles: boolean): boolean {
	return dispatch(target, event, bubbles, (element) => element[layoutSymbol].extras?.listeners);
}

/**
 * Marks the element and its ancestors to be laid out again, and returns the host of their document, if any. Whatever
 * changes how an element is measured or placed calls it, or later layouts keep what they measured and placed before
 * the change; whatever moves children also lowers firstDirtyChild to the first child it moves, as a style change
 * does. A few writers set layout state without calling it, where nothing kept from before goes stale:
 * - WidthSwitch and MarkdownTable show a choice and size the cells as they are laid out, where calling this would lay
 *   them and their ancestors out again for nothing: on every frame, or on the frame after each change if only a
 *   change called it. What they write follows from the width they are laid out at, measurements and places inside
 *   them are kept per width, and their measuring hooks work it out from the width rather than read it.
 * - MarkdownQuote shows or leaves out its bar as it is laid out, for the same reason. The bar moves its content
 *   without changing the content's width, so it also clears its flowWidth when the bar comes or goes.
 * - CodeBlockElement sets the minimum height of the code right before replacing its text, which calls this.
 * - The legacy bridge sets the hidden flag, padding, gap, direction, alignment and sizing of the elements it makes,
 *   which are volatile: laid out on every frame, without keeping a measurement. It sets the sizing of a
 *   DomComponent's element too, which only the element's parent reads: one of the bridge's own elements, or the
 *   document root, under which it is always the same.
 */
export function invalidateLayout(element: Element): DocumentHost | undefined {
	let child = element;
	let node = element[layoutSymbol];
	markDirty(node);
	for (let parent = node.parent; parent; parent = node.parent) {
		if (node.topLayer) return hostOf(parent);
		node = parent[layoutSymbol];
		node.firstDirtyChild = Math.min(node.firstDirtyChild, node.children.lastIndexOf(child));
		markDirty(node);
		child = parent;
	}
	return node.extras?.host;
}

function markDirty(node: LayoutNode): void {
	node.dirty = true;
	node.naturalHeightAt = NOT_MEASURED;
	if (node.extras) node.extras.intrinsicWidthAt = NOT_MEASURED;
}

function childrenChanged(parent: Element, index: number): DocumentHost | undefined {
	const node = parent[layoutSymbol];
	node.firstDirtyChild = Math.min(node.firstDirtyChild, index);
	return invalidateLayout(parent);
}

const REPAINT_ONLY_STYLES: ReadonlySet<PropertyKey> = new Set([
	"color",
	"backgroundColor",
	"bold",
	"dim",
	"italic",
	"underline",
	"inverse",
	"strikethrough",
	"borderColor",
	"opacity",
	"borderTopColor",
	"borderRightColor",
	"borderBottomColor",
	"borderLeftColor",
	"placeholderColor",
	"ghostTextColor",
	"selectionColor",
	"selectionBackgroundColor",
	"userSelect",
	"cursor",
	"textOverflow",
]);

/** Styles that decide how the parent places and paints the element; see FlexItemStyle.position. */
const POSITION_STYLES: ReadonlySet<PropertyKey> = new Set(["position", "top", "right", "bottom", "left"]);

export const styleChangedSymbol = Symbol("pi-tui.dom.styleChanged");

const ownerSymbol = Symbol("pi-tui.dom.owner");

interface OwnedStyle extends BoxStyle {
	readonly [ownerSymbol]: Element;
}

/** The side properties each shorthand sets, which setting or removing the shorthand clears, as in CSS. */
const LONGHANDS: ReadonlyMap<PropertyKey, readonly PropertyKey[]> = new Map([
	["borderStyle", ["borderTopStyle", "borderRightStyle", "borderBottomStyle", "borderLeftStyle"]],
	["borderColor", ["borderTopColor", "borderRightColor", "borderBottomColor", "borderLeftColor"]],
]);

function isStyleColor(value: unknown): value is StyleColor {
	if (typeof value !== "object" || value === null) return false;
	const kind = (value as { readonly kind?: unknown }).kind;
	return kind === "theme" || kind === "alpha" || kind === "rgb" || kind === "indexed" || kind === "oklch";
}

function sameStyleColor(a: StyleColor, b: StyleColor): boolean {
	if (a === b) return true;
	if (a.kind !== b.kind) return false;
	switch (a.kind) {
		case "theme":
			return a.name === (b as typeof a).name;
		case "indexed":
			return a.index === (b as typeof a).index;
		case "rgb": {
			const other = b as typeof a;
			return a.r === other.r && a.g === other.g && a.b === other.b;
		}
		case "oklch": {
			const other = b as typeof a;
			return Object.is(a.l, other.l) && Object.is(a.c, other.c) && Object.is(a.h, other.h);
		}
		case "alpha": {
			const other = b as typeof a;
			return Object.is(a.alpha, other.alpha) && sameStyleColor(a.color, other.color);
		}
	}
}

function sameStyleValue(prev: unknown, next: unknown): boolean {
	if (Object.is(prev, next)) return true;
	return isStyleColor(prev) && isStyleColor(next) && sameStyleColor(prev, next);
}

const notifyingHandler: ProxyHandler<OwnedStyle> = {
	set(target, key, value) {
		clearLonghands(target, key);
		if (!sameStyleValue(Reflect.get(target, key), value)) {
			Reflect.set(target, key, value);
			target[ownerSymbol][styleChangedSymbol](key);
		}
		return true;
	},
	deleteProperty(target, key) {
		clearLonghands(target, key);
		removeStyle(target, key);
		return true;
	},
};

function clearLonghands(target: OwnedStyle, key: PropertyKey): void {
	const longhands = LONGHANDS.get(key);
	if (longhands) for (const longhand of longhands) removeStyle(target, longhand);
}

function removeStyle(target: OwnedStyle, key: PropertyKey): void {
	if (Object.hasOwn(target, key)) {
		Reflect.deleteProperty(target, key);
		target[ownerSymbol][styleChangedSymbol](key);
	}
}

function attachOwner(values: BoxStyle, element: Element): asserts values is OwnedStyle {
	Object.defineProperty(values, ownerSymbol, { value: element });
}

function notifyingStyle(element: Element, values: BoxStyle): BoxStyle {
	attachOwner(values, element);
	return new Proxy(values, notifyingHandler);
}

/** Takes the element out of its parent's children, and returns the host of the document it leaves, if any. */
export function detach(element: Element, notifyRemoved = true): DocumentHost | undefined {
	const node = element[layoutSymbol];
	const parent = node.parent;
	if (!parent) return undefined;
	const oldRoot = rootOf(parent);
	const siblings = ensureChildArray(parent);
	const index = siblings.lastIndexOf(element);
	siblings.splice(index, 1);
	node.parent = null;
	node.rect = EMPTY_RECT;
	recount(parent, childKinds(element), 0);
	const host = childrenChanged(parent, index);
	if (notifyRemoved) leaveTopLayerIfRemoved(oldRoot);
	return host;
}

/** Puts an element without a parent at `index` among the box's children, and returns the host of its document. */
export function insertChild(box: Box, element: Element, index: number): DocumentHost | undefined {
	const node = box[layoutSymbol];
	if (node.children === NO_CHILDREN) node.children = [element];
	else ensureChildArray(box).splice(index, 0, element);
	element[layoutSymbol].parent = box;
	markContainsPolled(box, element);
	recount(box, 0, childKinds(element));
	return childrenChanged(box, index);
}

/**
 * Puts distinct elements without a parent last among the box's children, and returns the host of its document. A box
 * without an array of its own gets one of their exact size, since V8 leaves spare room in an array grown by pushing.
 */
export function appendChildren(box: Box, elements: readonly Element[]): DocumentHost | undefined {
	const node = box[layoutSymbol];
	const index = node.children.length;
	if (node.children !== NO_CHILDREN) {
		const children = ensureChildArray(box);
		for (const element of elements) children.push(element);
	} else if (elements.length > 0) {
		node.children = elements.slice();
	}
	for (const element of elements) {
		element[layoutSymbol].parent = box;
		markContainsPolled(box, element);
		recount(box, 0, childKinds(element));
	}
	return childrenChanged(box, index);
}

export function ensureChildArray(element: Element): Element[] {
	const node = element[layoutSymbol];
	if (node.children === NO_CHILDREN) node.children = [];
	return node.children as Element[];
}

/** Records on the box and its ancestors that a polled leaf may be inside them, when `child` is or holds one. */
export function markContainsPolled(box: Box, child: Element): void {
	const { extras } = child[layoutSymbol];
	if (!extras || (extras.layoutChanges !== "polled" && !extras.containsPolled)) return;
	for (let node: Element | null = box; node && !node[layoutSymbol].extras?.containsPolled; node = node.parent) {
		ensureExtras(node[layoutSymbol]).containsPolled = true;
	}
}

function assertCanContain(box: Box, element: Element): void {
	if (element[layoutSymbol].extras?.host) throw new Error("The document root cannot be moved");
	if (element[layoutSymbol].inline) throw new Error("A Span can only be put in a TextBlock or a Span");
	for (let ancestor: Element | null = box; ancestor; ancestor = ancestor.parent) {
		if (ancestor === element) throw new Error("An element cannot be inserted into itself or its descendants");
	}
}

export abstract class Element {
	/** @internal */
	declare readonly [hooksSymbol]?: LayoutHooks;
	/** @internal */
	readonly [layoutSymbol] = new LayoutNode();
	readonly style: FlexItemStyle & CharStyle & Pick<BoxStyle, "userSelect" | "cursor"> = notifyingStyle(
		this,
		this[layoutSymbol].style,
	);

	get parent(): Element | null {
		return this[layoutSymbol].parent;
	}

	/**
	 * The child elements, in one array that stays the same for the element's life and changes as they do, like the
	 * live collection a browser returns.
	 */
	get children(): readonly Element[] {
		return ensureChildArray(this);
	}

	/** Whether the element is the root of a document or inside one. */
	get isConnected(): boolean {
		return hostOf(this) !== undefined;
	}

	get hidden(): boolean {
		return this[layoutSymbol].hidden;
	}

	set hidden(hidden: boolean) {
		const node = this[layoutSymbol];
		if (node.hidden === hidden) return;
		if (hidden) {
			const root = rootOf(this);
			const active = root[layoutSymbol].extras?.activeElement ?? null;
			if (active && this.contains(active)) clearActiveElement(root, true);
		}
		node.hidden = hidden;
		invalidateLayout(this)?.requestRender();
	}

	get focusable(): boolean {
		return this[layoutSymbol].focusable;
	}

	set focusable(focusable: boolean) {
		const node = this[layoutSymbol];
		if (node.focusable === focusable) return;
		node.focusable = focusable;
		if (!focusable && this.isFocused) this.blur();
	}

	get autoFocus(): boolean {
		return this[layoutSymbol].autoFocus;
	}

	set autoFocus(autoFocus: boolean) {
		this[layoutSymbol].autoFocus = autoFocus;
	}

	get isFocused(): boolean {
		return rootOf(this)[layoutSymbol].extras?.activeElement === this;
	}

	focus(): void {
		if (!canFocusElement(this)) return;
		const root = rootOf(this);
		const extras = ensureExtras(root[layoutSymbol]);
		const previous = extras.activeElement;
		if (previous === this) return;
		extras.activeElement = this;
		extras.host?.onDomFocusChange?.(this);
		extras.host?.requestRender();
		if (previous !== null && rootOf(previous) === root) {
			dispatchEvent(previous, new TuiFocusEvent("blur", this), false);
			dispatchEvent(previous, new TuiFocusEvent("focusout", this), true);
		}
		if (extras.activeElement === this) {
			dispatchEvent(this, new TuiFocusEvent("focus", previous), false);
			dispatchEvent(this, new TuiFocusEvent("focusin", previous), true);
		}
	}

	blur(): void {
		const root = rootOf(this);
		if (root[layoutSymbol].extras?.activeElement !== this) return;
		clearActiveElement(root, true);
	}

	/**
	 * Redirects subsequent pointer events of an active press to this element until release, Escape, terminal blur, or
	 * removal. Unlike a browser, Escape and focus loss release capture because terminals can drop release packets, and
	 * unmounting dispatches lostpointercapture on the removed element itself rather than on document.
	 */
	setPointerCapture(): void {
		if (!this.isConnected) throw new Error("Cannot set pointer capture on a disconnected element");
		rootOf(this)[layoutSymbol].extras?.pointerCapture?.setCapture(this);
	}

	releasePointerCapture(): void {
		if (!this.isConnected) return;
		rootOf(this)[layoutSymbol].extras?.pointerCapture?.releaseCapture(this);
	}

	hasPointerCapture(): boolean {
		return rootOf(this)[layoutSymbol].extras?.pointerCapture?.capturedElement === this;
	}

	remove(): void {
		if (this[layoutSymbol].extras?.host) throw new Error("The document root cannot be removed");
		detach(this)?.requestRender();
	}

	/** Whether `other` is this element or inside it. */
	contains(other: Element | null): boolean {
		for (let element = other; element; element = element.parent) if (element === this) return true;
		return false;
	}

	addEventListener<K extends keyof ElementEventMap<this>>(
		type: K,
		listener: (event: ElementEventMap<this>[K]) => void,
		options?: ListenerOptions,
	): void {
		const extras = ensureExtras(this[layoutSymbol]);
		extras.listeners ??= [];
		addListener(extras.listeners, type as string, listener, options);
	}

	removeEventListener<K extends keyof ElementEventMap<this>>(
		type: K,
		listener: (event: ElementEventMap<this>[K]) => void,
		options?: { readonly capture?: boolean },
	): void {
		const listeners = this[layoutSymbol].extras?.listeners;
		if (listeners) removeListener(listeners, type as string, listener, options?.capture ?? false);
	}

	/**
	 * Scrolls the closest ScrollView around the element so that the element shows, as a browser does: `block` says where
	 * it goes up and down, and `inline` where it goes across. "nearest" scrolls only when the element does not show yet,
	 * and only as far as it takes. Both default to "nearest", as inline does in a browser, where block defaults to
	 * "start". Unlike a browser, which scrolls each scrolling ancestor in turn, it scrolls only the closest ScrollView.
	 * An element that is not laid out yet is scrolled to after the next layout.
	 */
	scrollIntoView(
		options: { readonly block?: ScrollLogicalPosition; readonly inline?: ScrollLogicalPosition } = {},
	): void {
		const block = options.block ?? "nearest";
		const inline = options.inline ?? "nearest";
		if (!scrollIntoViewNow(this, block, inline)) {
			const root = rootOf(this);
			if (root[layoutSymbol].extras?.host) {
				ensureExtras(root[layoutSymbol]).scrollRequest = { element: this, block, inline };
			}
		}
		hostOf(this)?.requestRender();
	}

	/** @internal */
	[styleChangedSymbol](key: PropertyKey): void {
		if (REPAINT_ONLY_STYLES.has(key)) {
			hostOf(this)?.requestRender();
			return;
		}
		const node = this[layoutSymbol];
		if (POSITION_STYLES.has(key)) {
			const kinds = childKinds(this);
			const { style } = node;
			node.absolute = style.position === "absolute";
			node.inset =
				style.top !== undefined || style.right !== undefined || style.bottom !== undefined || style.left !== undefined;
			if (node.parent) recount(node.parent, kinds, childKinds(this));
		}
		node.firstDirtyChild = 0;
		invalidateLayout(this)?.requestRender();
	}

	/**
	 * The element's box in screen cells, as of the last layout. It is an empty rect at the origin while the element
	 * is hidden, not laid out, or not in a document.
	 */
	getBoundingClientRect(): Rect {
		const { width, height } = this[layoutSymbol].rect;
		let x = 0;
		let y = 0;
		for (let element: Element = this; ; ) {
			const node = element[layoutSymbol];
			const { rect, hidden, parent, extras } = node;
			if (rect === EMPTY_RECT || hidden) break;
			x += rect.x + node.shiftX;
			y += rect.y + node.shiftY;
			if (node.topLayer) return { x, y, width, height };
			if (!parent) {
				if (extras?.host) return { x, y, width, height };
				break;
			}
			if (parent instanceof ScrollView) {
				x -= parent.scrollLeft;
				y -= parent.scrollTop;
			}
			element = parent;
		}
		return { x: 0, y: 0, width: 0, height: 0 };
	}

	/** The boxes the element covers in screen cells; empty while hidden, not laid out, or not in a document. */
	getClientRects(): readonly Rect[] {
		if (!rendered(this) || this[layoutSymbol].rect === EMPTY_RECT) return [];
		const rect = this.getBoundingClientRect();
		return rect.width === 0 && rect.height === 0 ? [] : [rect];
	}
}

export class Box extends Element {
	declare readonly style: BoxStyle;
	/** @internal */
	declare readonly [hooksSymbol]?: BoxHooks;

	append(...elements: Element[]): void {
		for (const element of elements) assertCanContain(this, element);
		let oldRoots: Set<Element> | undefined;
		for (const element of elements) {
			if (!element.parent) continue;
			(oldRoots ??= new Set()).add(rootOf(element));
			detach(element, false)?.requestRender();
		}
		const distinct = elements.length < 2 || new Set(elements).size === elements.length;
		const appended = distinct ? elements : elements.filter((element, index) => elements.lastIndexOf(element) === index);
		appendChildren(this, appended)?.requestRender();
		if (oldRoots) for (const oldRoot of oldRoots) leaveTopLayerIfRemoved(oldRoot);
	}

	/** Insert `element` before `child`, or last when `child` is null, moving it out of its current parent. */
	insertBefore(element: Element, child: Element | null): void {
		if (child !== null && child.parent !== this) throw new Error("The reference element is not a child of this box");
		assertCanContain(this, element);
		const children = this[layoutSymbol].children;
		const before = child === element ? (children[children.indexOf(element) + 1] ?? null) : child;
		const oldRoot = element.parent ? rootOf(element) : undefined;
		detach(element, false)?.requestRender();
		insertChild(this, element, before === null ? children.length : children.indexOf(before))?.requestRender();
		if (oldRoot) leaveTopLayerIfRemoved(oldRoot);
	}

	replaceChildren(...elements: Element[]): void {
		for (const element of elements) assertCanContain(this, element);
		const children = this[layoutSymbol].children;
		for (const child of children) {
			recount(this, childKinds(child), 0);
			child[layoutSymbol].parent = null;
			child[layoutSymbol].rect = EMPTY_RECT;
		}
		if (children.length > 0) ensureChildArray(this).length = 0;
		this.append(...elements);
		childrenChanged(this, 0)?.requestRender();
		leaveTopLayerIfRemoved(rootOf(this));
	}
}

export const scrollMetricsSymbol = Symbol("pi-tui.dom.scrollMetrics");
export const scrollToSymbol = Symbol("pi-tui.dom.scrollTo");
export const scrollByRowsSymbol = Symbol("pi-tui.dom.scrollByRows");
export const scrollControlSymbol = Symbol("pi-tui.dom.scrollControl");

export interface ScrollControl {
	isStick(): boolean;
	isFollowingBottom(): boolean;
	hasLaidOut(): boolean;
	setFollowingBottom(following: boolean): void;
	consumePending(): {
		readonly scrollToBottom: boolean;
		readonly explicitTop: boolean;
		readonly targetTop: number | undefined;
	};
	syncScrollTop(scrollTop: number, contentHeight: number): void;
	finishVirtualLayout(scrollTop: number, contentHeight: number, viewportHeight: number): void;
	scrollTo(scrollTop: number, disableFollow?: boolean): void;
	onExplicitScroll: ((kind: "top" | "bottom" | "stick", targetTop: number, disableFollow: boolean) => void) | undefined;
}

export interface ScrollViewEventMap<TSelf = ScrollView> extends ElementEventMap<TSelf> {
	/** Sent after scrollTop or scrollLeft changes. Does not bubble. */
	scroll: TuiEvent<TSelf, TSelf>;
}

export interface ScrollMetrics {
	/** The width of the content, padding and border included, as of the last layout. */
	contentWidth: number;
	/** The height of the content, padding and border included, as of the last layout. */
	contentHeight: number;
	/**
	 * The width the view shows the content in, as of the last layout: its border included, and the column it keeps for a
	 * scroll bar left out.
	 */
	viewportWidth: number;
	/**
	 * The height the view shows the content in, as of the last layout: its border included, and the row it keeps for a
	 * scroll bar left out.
	 */
	viewportHeight: number;
	/** The scroll bar whose thumb the pointer drags: "x" the one across the view, "y" the one down its side. */
	dragged: "x" | "y" | undefined;
}

export interface ScrollStyle extends BoxStyle {
	/**
	 * The scroll bars of the view, both the one down its side and the one across it, as scrollbar-width sets both in a
	 * browser. "auto", the default, keeps the last column inside the border for the bar down the side, as
	 * scrollbar-gutter: stable does, though unlike it not where overflowY is "hidden", and draws the bar there while
	 * the content is taller than the view. The bar across takes the last row inside the border while the content is
	 * wider than the view, as a browser's classic scroll bar does, and the view shows its content in one row less.
	 * "thin" keeps no room and draws only the thumbs. A view that draws the right or the bottom side of its border gets
	 * the thumb on that side, in that side's color, and any other view over its last column or row, in borderColor,
	 * where the thumb takes the pointer before the content under it. "none" keeps no room and draws no bar.
	 */
	scrollbarWidth?: "auto" | "thin" | "none";
	/**
	 * "auto", the default, passes a turn of the wheel the view cannot scroll by at all, either way, on to the views
	 * around it, and then to the document's scrolling element, as scroll chaining does in a browser. "contain" keeps
	 * the wheel over the view in it, as overscroll-behavior: contain does, even when the view has nothing to scroll.
	 */
	overscrollBehavior?: "auto" | "contain";
	/**
	 * "auto" lets the wheel scroll the view sideways, and shows a scroll bar across it while its content is wider than
	 * the view, as overflow-x: auto does in a browser. "hidden", the default, lets only scrollLeft and scrollIntoView()
	 * scroll it that way, and shows no bar, as overflow-x: hidden does. The default differs from a browser, where a box
	 * with overflow-y: auto that does not set overflow-x scrolls sideways too.
	 */
	overflowX?: "auto" | "hidden";
	/**
	 * "auto", the default, lets the wheel scroll the view up and down, and shows a scroll bar down its side while its
	 * content is taller than the view, as overflow-y: auto does in a browser. "hidden" lets only scrollTop and
	 * scrollIntoView() scroll it that way, and shows no bar, as overflow-y: hidden does.
	 */
	overflowY?: "auto" | "hidden";
}

/**
 * A box that shows its children through a window it scrolls, as a browser box with overflow: auto does: up and down,
 * and sideways where its overflowX is "auto". The wheel scrolls it, and its scroll bar can be dragged.
 */
export class ScrollView extends Box {
	declare readonly style: ScrollStyle;
	/** @internal */
	override readonly [hooksSymbol]: ScrollHooks = {
		contentWidth: (width) => this.contentWidth(width),
		afterLayout: (contentHeight, viewportHeight) => {
			this.layOutAcross();
			this.afterLayout(contentHeight, viewportHeight - scrollbarRows(this));
		},
	};
	/** @internal */
	readonly [scrollMetricsSymbol]: ScrollMetrics = {
		contentWidth: 0,
		contentHeight: 0,
		viewportWidth: 0,
		viewportHeight: 0,
		dragged: undefined,
	};
	/** @internal */
	readonly [scrollControlSymbol]: ScrollControl = {
		isStick: () => this.stick,
		isFollowingBottom: () => this.followingBottom,
		hasLaidOut: () => this.hasLaidOut,
		setFollowingBottom: (following) => {
			this.followingBottom = this.stick && following;
		},
		consumePending: () => {
			const pending = {
				scrollToBottom: this.pendingScrollToBottom,
				explicitTop: this.pendingExplicitTop,
				targetTop: this.pendingTargetTop,
			};
			this.pendingScrollToBottom = false;
			this.pendingExplicitTop = false;
			this.pendingTargetTop = undefined;
			return pending;
		},
		syncScrollTop: (scrollTop, contentHeight) => {
			const metrics = this[scrollMetricsSymbol];
			metrics.contentHeight = contentHeight;
			const maxTop = Math.max(0, contentHeight - metrics.viewportHeight);
			this.currentScrollTop = Math.max(0, Math.min(scrollTop, maxTop));
		},
		finishVirtualLayout: (scrollTop, contentHeight, viewportHeight) => {
			this.layOutAcross();
			const metrics = this[scrollMetricsSymbol];
			const adjustedViewport = Math.max(0, viewportHeight - scrollbarRows(this));
			metrics.contentHeight = contentHeight;
			metrics.viewportHeight = adjustedViewport;
			this.hasLaidOut = true;
			const maxTop = Math.max(0, contentHeight - adjustedViewport);
			this.currentScrollTop = Math.max(0, Math.min(scrollTop, maxTop));
			this.emitScrollIfChanged(this.currentScrollLeft, this.currentScrollTop);
		},
		scrollTo: (scrollTop, disableFollow = false) => {
			this.scrollToInternal(this.currentScrollLeft, scrollTop, disableFollow);
		},
		onExplicitScroll: undefined,
	};
	private currentScrollLeft = 0;
	private currentScrollTop = 0;
	private emittedScrollLeft = 0;
	private emittedScrollTop = 0;
	private pendingTargetLeft: number | undefined;
	private pendingTargetTop: number | undefined;
	private stick = false;
	private followingBottom = false;
	private hasLaidOut = false;
	private pendingScrollToBottom = false;
	private pendingExplicitTop = false;
	private pendingDisableFollow = false;

	/**
	 * When true, initial layout and subsequent content or viewport growth keep the view pinned to maxScrollTop.
	 * Scrolling upward pauses bottom-following while leaving stickToBottom true; scrolling back to the bottom or calling
	 * scrollToBottom() resumes bottom-following.
	 */
	get stickToBottom(): boolean {
		return this.stick;
	}

	set stickToBottom(stick: boolean) {
		if (stick === this.stick) return;
		this.stick = stick;
		this.followingBottom = stick;
		this.pendingDisableFollow = false;
		if (!stick) {
			this.pendingScrollToBottom = false;
			this[scrollControlSymbol].onExplicitScroll?.("stick", this.currentScrollTop, false);
			return;
		}
		this.pendingExplicitTop = false;
		this.pendingTargetTop = undefined;
		this[scrollControlSymbol].onExplicitScroll?.("stick", this.currentScrollTop, false);
		if (this.hasLaidOut && !this[layoutSymbol].dirty) {
			const maxTop = this.maxScrollTop();
			if (this.currentScrollTop !== maxTop) {
				this.currentScrollTop = maxTop;
				invalidateLayout(this)?.requestRender();
				this.emitScrollIfChanged(this.currentScrollLeft, maxTop);
				return;
			}
		}
		invalidateLayout(this)?.requestRender();
	}

	get isAtBottom(): boolean {
		return this.scrollTop >= Math.max(0, this.scrollHeight - this.clientHeight);
	}

	scrollToBottom(): void {
		if (this.stick) this.followingBottom = true;
		this.pendingExplicitTop = false;
		this.pendingDisableFollow = false;
		this.pendingTargetTop = undefined;
		this[scrollControlSymbol].onExplicitScroll?.("bottom", this.currentScrollTop, false);
		if (!this.hasLaidOut || this[layoutSymbol].dirty) {
			this.pendingScrollToBottom = true;
			const host = invalidateLayout(this);
			(host?.requestViewRender ?? host?.requestRender)?.();
			return;
		}
		const maxTop = this.maxScrollTop();
		if (this.currentScrollTop !== maxTop) {
			this.currentScrollTop = maxTop;
			const host = invalidateLayout(this);
			(host?.requestViewRender ?? host?.requestRender)?.();
			this.emitScrollIfChanged(this.currentScrollLeft, maxTop);
		} else {
			const host = hostOf(this);
			(host?.requestViewRender ?? host?.requestRender)?.();
		}
	}

	/**
	 * The columns the view is scrolled by from the left edge of its content, as Element.scrollLeft is in a browser: from
	 * 0, which shows that edge, to scrollWidth - clientWidth, which shows the right edge. When the view is laid out and
	 * clean, setting it clamps immediately to that range; while dirty, the next layout clamps it.
	 */
	get scrollLeft(): number {
		return this.currentScrollLeft;
	}

	set scrollLeft(scrollLeft: number) {
		this[scrollToSymbol](scrollLeft, this.currentScrollTop);
	}

	get scrollTop(): number {
		return this.currentScrollTop;
	}

	/** Scrolling moves what the view shows over its content, which stays where it was laid out. */
	set scrollTop(scrollTop: number) {
		this[scrollToSymbol](this.currentScrollLeft, scrollTop);
	}

	/** @internal Updates both scroll axes at once so a diagonal wheel or scrollIntoView emits at most one scroll event. */
	[scrollToSymbol](scrollLeft: number, scrollTop: number): void {
		this.scrollToInternal(scrollLeft, scrollTop, false);
	}

	/** @internal */
	[scrollByRowsSymbol](deltaY: number): number {
		const requested = Number.isFinite(deltaY) ? Math.trunc(deltaY) : 0;
		if (requested === 0 || this[layoutSymbol].style.overflowY === "hidden") return requested;
		const maxTop = this.maxScrollTop();
		const start = this.stick && this.followingBottom && this.hasLaidOut ? maxTop : this.currentScrollTop;
		const next = Math.max(0, Math.min(maxTop, start + requested));
		const moved = next - start;
		if (moved !== 0 || (this.stick && this.followingBottom !== (next >= maxTop))) {
			this.scrollToInternal(this.currentScrollLeft, next, false);
		}
		return requested - moved;
	}

	private scrollToInternal(scrollLeft: number, scrollTop: number, disableFollow: boolean): void {
		const nextLeft = normalizeScrollOffset(scrollLeft);
		const nextTop = normalizeScrollOffset(scrollTop);
		const leftChanged = nextLeft !== this.currentScrollLeft;
		const topChanged = nextTop !== this.currentScrollTop;
		const followSuppression = disableFollow && this.followingBottom;
		if (!leftChanged && !topChanged && !followSuppression) return;
		const clean = this.hasLaidOut && !this[layoutSymbol].dirty;
		if (leftChanged) {
			if (clean) {
				const maxLeft = this.maxScrollLeft();
				this.pendingTargetLeft = nextLeft > maxLeft ? nextLeft : undefined;
				this.currentScrollLeft = Math.min(nextLeft, maxLeft);
			} else {
				this.pendingTargetLeft = undefined;
				this.currentScrollLeft = nextLeft;
			}
		}
		if (topChanged || followSuppression) {
			this.pendingScrollToBottom = false;
			if (clean) {
				const maxTop = this.maxScrollTop();
				const clampedTop = Math.min(nextTop, maxTop);
				if (this.stick) this.followingBottom = !disableFollow && clampedTop >= maxTop;
				this.pendingDisableFollow = false;
				this.pendingTargetTop = nextTop > maxTop ? nextTop : undefined;
				this.currentScrollTop = clampedTop;
			} else {
				this.pendingTargetTop = undefined;
				this.pendingExplicitTop = true;
				this.pendingDisableFollow = disableFollow;
				if (disableFollow) this.followingBottom = false;
				this.currentScrollTop = nextTop;
			}
			this[scrollControlSymbol].onExplicitScroll?.("top", this.currentScrollTop, disableFollow);
		}
		const host = invalidateLayout(this);
		(host?.requestViewRender ?? host?.requestRender)?.();
		if (clean) {
			this.emitScrollIfChanged(this.currentScrollLeft, this.currentScrollTop);
		}
	}

	override addEventListener<K extends keyof ScrollViewEventMap<this>>(
		type: K,
		listener: (event: ScrollViewEventMap<this>[K]) => void,
		options?: ListenerOptions,
	): void {
		super.addEventListener(type as keyof ElementEventMap<this>, listener as never, options);
	}

	override removeEventListener<K extends keyof ScrollViewEventMap<this>>(
		type: K,
		listener: (event: ScrollViewEventMap<this>[K]) => void,
		options?: { readonly capture?: boolean },
	): void {
		super.removeEventListener(type as keyof ElementEventMap<this>, listener as never, options);
	}

	/**
	 * The columns of its content, padding included, as of the last layout, as Element.scrollWidth is in a browser. The
	 * content reaches as far right as its children in flow do. Unlike a browser, where it is never less than
	 * clientWidth, it is less while they end before the right edge of the view, as scrollHeight is while they end
	 * above its bottom.
	 */
	get scrollWidth(): number {
		return Math.max(0, this[scrollMetricsSymbol].contentWidth - this.borderColumns());
	}

	/** The rows of its content, padding included, as of the last layout. */
	get scrollHeight(): number {
		return Math.max(0, this[scrollMetricsSymbol].contentHeight - this.borderRows());
	}

	/**
	 * The columns it shows its content in, inside its border and without the column it keeps for a scroll bar, as of
	 * the last layout, as Element.clientWidth is in a browser.
	 */
	get clientWidth(): number {
		return Math.max(0, this[scrollMetricsSymbol].viewportWidth - this.borderColumns());
	}

	/**
	 * The rows it shows its content in, inside its border and above the row it keeps for a scroll bar, as of the last
	 * layout.
	 */
	get clientHeight(): number {
		return Math.max(0, this[scrollMetricsSymbol].viewportHeight - this.borderRows());
	}

	protected contentWidth(width: number): number {
		const { scrollbarWidth = "auto", overflowY } = this[layoutSymbol].style;
		return scrollbarWidth === "auto" && overflowY !== "hidden" ? Math.max(0, width - 1) : width;
	}

	private borderColumns(): number {
		const borders = bordersOf(this[layoutSymbol].style);
		return borders.left + borders.right;
	}

	private borderRows(): number {
		const borders = bordersOf(this[layoutSymbol].style);
		return borders.top + borders.bottom;
	}

	private maxScrollLeft(): number {
		const metrics = this[scrollMetricsSymbol];
		return Math.max(0, metrics.contentWidth - metrics.viewportWidth);
	}

	private maxScrollTop(): number {
		const metrics = this[scrollMetricsSymbol];
		return Math.max(0, metrics.contentHeight - metrics.viewportHeight);
	}

	private emitScrollIfChanged(left: number, top: number): void {
		if (left === this.emittedScrollLeft && top === this.emittedScrollTop) return;
		this.emittedScrollLeft = left;
		this.emittedScrollTop = top;
		dispatchEvent(this, new TuiEvent("scroll"), false);
	}

	/** Measures how wide the content and the view are, once the content is laid out, and keeps scrollLeft in range. */
	private layOutAcross(): void {
		const node = this[layoutSymbol];
		const metrics = this[scrollMetricsSymbol];
		const insets = insetsOf(node.style);
		let right = insets.left;
		for (const child of node.children) {
			const { rect, inFlow } = child[layoutSymbol];
			if (inFlow && rect !== EMPTY_RECT) right = Math.max(right, rect.x + rect.width);
		}
		metrics.contentWidth = right + insets.right;
		metrics.viewportWidth = this.contentWidth(node.rect.width);
		const maxScrollLeft = metrics.contentWidth - metrics.viewportWidth;
		const targetLeft = this.pendingTargetLeft ?? this.currentScrollLeft;
		this.pendingTargetLeft = undefined;
		this.currentScrollLeft = Math.max(0, Math.min(targetLeft, maxScrollLeft));
	}

	protected afterLayout(contentHeight: number, viewportHeight: number): void {
		const metrics = this[scrollMetricsSymbol];
		metrics.contentHeight = contentHeight;
		metrics.viewportHeight = viewportHeight;
		this.hasLaidOut = true;
		const maxTop = Math.max(0, contentHeight - viewportHeight);
		if (this.pendingScrollToBottom) {
			this.pendingScrollToBottom = false;
			this.pendingExplicitTop = false;
			this.pendingTargetTop = undefined;
			this.currentScrollTop = maxTop;
			if (this.stick) this.followingBottom = true;
		} else if (this.stick && this.followingBottom && !this.pendingExplicitTop) {
			this.pendingTargetTop = undefined;
			this.currentScrollTop = maxTop;
		} else {
			const explicitTop = this.pendingExplicitTop;
			const disableFollow = this.pendingDisableFollow;
			this.pendingExplicitTop = false;
			this.pendingDisableFollow = false;
			const targetTop = this.pendingTargetTop ?? this.currentScrollTop;
			this.pendingTargetTop = undefined;
			this.currentScrollTop = Math.max(0, Math.min(targetTop, maxTop));
			if (this.stick && explicitTop) this.followingBottom = !disableFollow && this.currentScrollTop >= maxTop;
		}
		this.emitScrollIfChanged(this.currentScrollLeft, this.currentScrollTop);
	}
}

function normalizeScrollOffset(offset: number): number {
	return Number.isNaN(offset) ? 0 : Math.max(0, Math.trunc(offset));
}

/**
 * The rows a view keeps across its bottom for a scroll bar, as of its last layout: 1 while its scrollbarWidth "auto"
 * draws a bar there, as its content is wider than it, and 0 otherwise.
 */
export function scrollbarRows(view: ScrollView): number {
	const { style } = view[layoutSymbol];
	const { contentWidth, viewportWidth } = view[scrollMetricsSymbol];
	const auto = style.scrollbarWidth === undefined || style.scrollbarWidth === "auto";
	return auto && style.overflowX === "auto" && contentWidth > viewportWidth ? 1 : 0;
}

/** Where scrollIntoView() puts an element in the view on one axis, as in a browser. */
export type ScrollLogicalPosition = "start" | "center" | "end" | "nearest";

/** Scrolls the closest ScrollView around a laid-out element to show it; false when the element is not laid out. */
export function scrollIntoViewNow(
	element: Element,
	block: ScrollLogicalPosition,
	inline: ScrollLogicalPosition,
): boolean {
	const node = element[layoutSymbol];
	if (node.rect === EMPTY_RECT || node.hidden) return false;
	let left = 0;
	let top = 0;
	for (let child: Element = element; ; ) {
		const { rect, parent } = child[layoutSymbol];
		left += rect.x + child[layoutSymbol].shiftX;
		top += rect.y + child[layoutSymbol].shiftY;
		if (!parent || child[layoutSymbol].topLayer) return true;
		if (parent instanceof ScrollView) {
			const { contentWidth, contentHeight, viewportWidth, viewportHeight } = parent[scrollMetricsSymbol];
			const insets = insetsOf(parent[layoutSymbol].style);
			const shownWidth = viewportWidth - insets.left - insets.right;
			const shownHeight = viewportHeight - insets.top - insets.bottom;
			const scrollLeft = scrollTarget(inline, parent.scrollLeft, left - insets.left, node.rect.width, shownWidth);
			const scrollTop = scrollTarget(block, parent.scrollTop, top - insets.top, node.rect.height, shownHeight);
			parent[scrollToSymbol](
				Math.max(0, Math.min(contentWidth - viewportWidth, scrollLeft)),
				Math.max(0, Math.min(contentHeight - viewportHeight, scrollTop)),
			);
			return true;
		}
		if (parent[layoutSymbol].rect === EMPTY_RECT) return false;
		child = parent;
	}
}

/**
 * Where to scroll a view that shows `shown` cells of its content on an axis, and is scrolled to `current`, to put an
 * item there `size` cells long, which starts `start` cells into the content.
 */
export function scrollTarget(
	position: ScrollLogicalPosition,
	current: number,
	start: number,
	size: number,
	shown: number,
): number {
	const end = start + size - shown;
	if (position === "start") return start;
	if (position === "end") return end;
	if (position === "center") return Math.round(start + size / 2 - shown / 2);
	if (current > start) return start;
	return current < end ? Math.min(start, end) : current;
}

export abstract class CellCanvas extends Element {
	/**
	 * Whether the canvas calls requestLayout() whenever its measurements change. Any other canvas is measured again
	 * at the start of every frame that may change it, and laid out again, with its ancestors, when a measurement
	 * changed.
	 */
	static readonly reportsLayoutChanges: boolean = false;

	/** @internal */
	override readonly [hooksSymbol]: CanvasHooks = {
		measureWidth: (width) => this.measureWidth(width),
		measureHeight: (width) => this.measureHeight(width),
		paint: (context) => this.paint(context),
		beforeLayout: (rect) => this.beforeLayout(rect),
	};

	constructor() {
		super();
		if (!(new.target as typeof CellCanvas).reportsLayoutChanges) {
			ensureExtras(this[layoutSymbol]).layoutChanges = "polled";
		}
	}

	/** Measures and lays out the canvas again on the next frame, and asks its document for that frame. */
	protected requestLayout(): void {
		invalidateLayout(this)?.requestRender();
	}

	protected abstract measureWidth(width: number): number;
	protected abstract measureHeight(width: number): number;
	protected abstract paint(context: PaintContext): void;
	protected beforeLayout(_rect: Rect): void {}
}
