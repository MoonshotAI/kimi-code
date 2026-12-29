import { reportCallbackError } from "../callback-errors.ts";
import type { TextAttributes } from "../colors.ts";
import type { StyleColor } from "./color.ts";
import type { StackSizing } from "../components/stack.ts";
import type { ParsedLine } from "./ansi-line.ts";
import type { DocumentHost, TuiDocument } from "./document.ts";
import type { ResizeObserver } from "./resize-observer.ts";
import type { Span } from "./text.ts";
import {
	addListener,
	dispatch,
	type ElementEventMap,
	type eventMap,
	type ListenedEvent,
	type ListenerOptions,
	type Listeners,
	removeListener,
	type TuiEvent,
	TuiFocusEvent,
} from "./events.ts";

/** Marks the type of an element that goes in a line of text, a Span, so that a Box cannot take one. */
export const inlineElementSymbol: unique symbol = Symbol("pi-tui.dom.inlineElement");
/** The key of what before(), after() and replaceWith() do on an element in a line of text. */
export const siblingMutationSymbol: unique symbol = Symbol("pi-tui.dom.siblingMutation");

/** How a Span puts nodes next to itself, or in its place, among the strings and spans around it. */
export interface InlineSiblingHooks {
	before(nodes: readonly (Span | string)[]): void;
	after(nodes: readonly (Span | string)[]): void;
	replaceWith(nodes: readonly (Span | string)[]): void;
}

/** An element that a Box can hold: any but a Span. */
export type BlockChild = Element & { readonly [inlineElementSymbol]?: never };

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

export function intersect(a: Rect, b: Rect): Rect {
	const x = Math.max(a.x, b.x);
	const y = Math.max(a.y, b.y);
	const right = Math.min(a.x + a.width, b.x + b.width);
	const bottom = Math.min(a.y + a.height, b.y + b.height);
	return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

/** The smallest box around `rects`, or undefined when there are none. */
export function boxAround(rects: readonly Rect[]): Rect | undefined {
	if (rects.length === 0) return undefined;
	const x = Math.min(...rects.map((rect) => rect.x));
	const y = Math.min(...rects.map((rect) => rect.y));
	const right = Math.max(...rects.map((rect) => rect.x + rect.width));
	const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
	return { x, y, width: right - x, height: bottom - y };
}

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
	/**
	 * How much of what does not fit the element gives up, next to its size: 1 by default, down to its minimum size. In a
	 * ScrollView it is 0 by default, as the view scrolls, and children that set it give up their room before it does.
	 */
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
	 * that axis, and then top or left places it. On an axis without insets, it goes where the parent's justifyContent
	 * puts children along its flexDirection, or, across it, where the parent's alignItems puts it, with "stretch" at the
	 * start. It can paint over the parent's border and outside the parent, unless the parent is a ScrollView, a Dialog
	 * or a Popover, which clip it to their padding box, as overflow: auto does.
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

/**
 * Styles that take over from the element's others while it is in a state, as rules with these selectors do in a style
 * sheet. When it is in several, the later one here wins, whatever order the object lists them in: "&:focus-within"
 * while the element or something inside it has the focus, "&:hover" while the pointer is over it, "&:focus-visible"
 * while it has the focus and should show it, which a press on anything but a text control does not ask for until a key
 * is pressed without Ctrl, Alt or Meta, and "&:active" while the main button is down on it. A shorthand such as
 * borderColor replaces the sides that the styles before it set.
 *
 * What is assigned is copied: change it through `element.style["&:hover"]`, or assign another object.
 */
export interface StateStyles<TStyle> {
	"&:focus-within"?: TStyle;
	"&:hover"?: TStyle;
	"&:focus-visible"?: TStyle;
	"&:active"?: TStyle;
}

/** What BoxStyle has besides its states. */
export interface BaseBoxStyle extends FlexItemStyle {
	flexDirection?: "column" | "row";
	/**
	 * "wrap" moves children of a row that do not fit to further lines below, as CSS flex-wrap: wrap does. A child moves
	 * whole, and one wider than the box gets a line of its own, where it shrinks by its flexShrink. flexGrow, flexShrink
	 * and alignItems work within each line, and the lines share the rows left in a taller box, in whole rows.
	 *
	 * Unlike CSS:
	 * - Children of a column stay in one column.
	 * - A child without a minWidth can be narrower than its longest word, so one with a flexBasis of 0 takes no room when
	 *   the lines are made. In a ScrollView whose overflowX is "auto" it has a minimum; see there.
	 */
	flexWrap?: "nowrap" | "wrap";
	/**
	 * The space between children, and between the lines of a row that wraps. Setting it clears rowGap and columnGap, as
	 * the CSS shorthand does.
	 */
	gap?: number;
	/** The rows between children of a column, or between the lines of a row that wraps, in place of gap. */
	rowGap?: number;
	/** The columns between children of a row, in place of gap. */
	columnGap?: number;
	/**
	 * Where children sit across flexDirection: in a row across it, or across their line when it wraps, and in a column
	 * across its content width. "stretch", the default, makes a child that does not set its size there as long as the row
	 * or the column is wide; with any other value the child is as long as its content. An absolutely positioned child
	 * without insets across the box sits where alignItems puts it, with "stretch" at the start. "flex-start" and
	 * "flex-end" are "start" and "end".
	 */
	alignItems?: "stretch" | "start" | "end" | "flex-start" | "flex-end" | "center";
	/**
	 * Where the children in flow sit along flexDirection, as CSS justify-content does: "start", the default, packs them
	 * at the start of the content box, "end" at its end, and "center" in its middle, so children that do not fit stick
	 * out past its start, where the box cuts them off. "space-between" puts the first child at the start, the last at the
	 * end, and the room that is left between them in equal parts, in whole cells; a child on its own, and children that
	 * do not fit, go to the start. "flex-start" and "flex-end" are "start" and "end". Each line of a row that wraps is
	 * packed on its own. An absolutely positioned child without an inset along flexDirection goes where it would as the
	 * only child, as its static position does in CSS.
	 *
	 * Unlike CSS:
	 * - A child shrinks below the size of its content to fit, down to its minimum size, so children stick out only when
	 *   they cannot shrink further, as with flexShrink 0.
	 * - In a ScrollView, children that do not fit start at its start, so all of them can be scrolled to, as with
	 *   justify-content: safe end.
	 */
	justifyContent?: "start" | "end" | "flex-start" | "flex-end" | "center" | "space-between";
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
	 * The color under the box's border, padding and content, as CSS background-color is with its default
	 * background-clip: border-box. The border and the children paint over it, and their cells without a background of
	 * their own keep it. Unset, the box paints no background, as with CSS's transparent. An opaque color hides what was
	 * painted under the box, and a color with an opacity, such as withAlpha() makes, mixes with it.
	 *
	 * Unlike CSS:
	 * - A color with an opacity paints nothing until the terminal reported its background, as on a TextBlock.
	 * - An opaque color also hides the lines of an AnsiComponentElement in the box, which a host paints before the
	 *   elements.
	 */
	backgroundColor?: StyleColor;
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
	/**
	 * The mouse pointer shape over the element. An element without a value takes the closest one set around it; over
	 * text, links and text controls "auto" (the default) resolves as in a browser, and scroll bars keep the arrow. As
	 * in Chromium's UA stylesheet, Input, TextArea and a Span with an href resolve "auto" by default rather than
	 * inheriting an ancestor's cursor, and an explicit cursor on them overrides it. Shape names go to the terminal as
	 * OSC 22, which terminals inside a multiplexer do not receive.
	 */
	cursor?: Cursor;
	/** Whether the element takes pointer events; see PointerEvents. */
	pointerEvents?: PointerEvents;
}

export interface BoxStyle extends BaseBoxStyle, StateStyles<BaseBoxStyle> {}

/**
 * The mouse pointer shapes of CSS `cursor`, sent to the terminal as OSC 22 pointer-shape names. Terminals that do not
 * support OSC 22 keep their own pointer, and nothing is sent inside tmux, screen or zellij.
 */
export type Cursor =
	| "auto"
	| "default"
	| "none"
	| "context-menu"
	| "help"
	| "pointer"
	| "progress"
	| "wait"
	| "cell"
	| "crosshair"
	| "text"
	| "vertical-text"
	| "alias"
	| "copy"
	| "move"
	| "no-drop"
	| "not-allowed"
	| "grab"
	| "grabbing"
	| "e-resize"
	| "n-resize"
	| "ne-resize"
	| "nw-resize"
	| "s-resize"
	| "se-resize"
	| "sw-resize"
	| "w-resize"
	| "ew-resize"
	| "ns-resize"
	| "nesw-resize"
	| "nwse-resize"
	| "col-resize"
	| "row-resize"
	| "all-scroll"
	| "zoom-in"
	| "zoom-out";

export type ConcreteCursor = Exclude<Cursor, "auto">;

/**
 * Whether text can be selected, or whether a box bounds a selection. An element without a value takes the closest one
 * set around it, as in CSS, where a box set to "contain" passes on "text". As in Chromium, a press starts no selection
 * when the element it goes to, the span under the pointer or else the element hit, is "none" by its own value or the
 * one around it. A drag that ends on "none" ends at the nearest text.
 */
export type UserSelect = "text" | "none" | "contain";

/**
 * "none" keeps the element from being the target of pointer events, as CSS pointer-events: none does: the pointer goes
 * to what is under it, which takes the hover, the press, the click and the wheel, sets the pointer shape, decides
 * whether a press starts a selection, and on a click opens the link it is in. An element without a value takes the
 * closest one set around it, as in CSS, so a child set to "auto" takes the pointer again. A selection still takes in
 * text set to "none", and a copy includes it, so a decoration inside selectable text, such as a list marker, sets
 * userSelect "none" as well: a press on it then starts a selection in the text under it, and a copy leaves it out.
 */
export type PointerEvents = "auto" | "none";

export interface Insets {
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
	readonly left: number;
}

/** The border cells on each side of a box: a side's own style, when set, decides that side. */
export function bordersOf(style: BaseBoxStyle): Insets {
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
export function insetsOf(style: BaseBoxStyle): Insets {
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
	/** The background of the cells the text takes. Unset, they keep the one painted under them, as CSS's transparent. */
	backgroundColor?: StyleColor;
}

/** What TextBlockStyle has besides its states. */
export interface BaseTextBlockStyle extends FlexItemStyle, CharStyle {
	userSelect?: "text" | "none";
	/** The pointer shape over the block and its spans, which override it. See BoxStyle.cursor. */
	cursor?: Cursor;
	/** Whether the block and its spans take pointer events; see PointerEvents. */
	pointerEvents?: PointerEvents;
	/**
	 * "nowrap" keeps each line of the text on one row, cut at the right edge, as CSS text-wrap: nowrap does. A
	 * ScrollView whose overflowX is "auto" scrolls to its end instead; see there.
	 */
	textWrap?: "wrap" | "nowrap";
	/**
	 * "ellipsis" ends a row cut at the right edge with …, as CSS text-overflow: ellipsis does. As in Chrome, the …
	 * belongs to the text its row shows last: it takes the style of that text and the pointer events over it. It stands
	 * for the rest of the row, which a selection that reaches it copies, and a search finds no match under it.
	 */
	textOverflow?: "clip" | "ellipsis";
	/**
	 * Shows at most this many rows of the text, as CSS line-clamp does. When more text follows the last row shown, that
	 * row ends with an ellipsis, …, cut to leave room for it where it is too wide, and the text after it is neither
	 * painted nor measured: the block is only as tall as the rows it shows, and as wide as them where its content sets
	 * its width. The ellipsis follows the rules of the one of textOverflow, and belongs to the line break the row ends
	 * at where the row keeps all its text, as in Chrome. It stands for all the text it hides, which a selection that
	 * reaches it, or goes past the block, copies. Spans in the rows it hides get no pointer events.
	 *
	 * Unlike CSS, which sizes the block as if there were no ellipsis, the ellipsis counts toward the width the content
	 * sets: a row that fits keeps its text whole, with the ellipsis after it.
	 */
	lineClamp?: number;
}

export interface TextBlockStyle extends BaseTextBlockStyle, StateStyles<BaseTextBlockStyle> {}

/** What SpanStyle has besides its states. */
export interface BaseSpanStyle extends CharStyle {
	userSelect?: "text" | "none";
	/** The pointer shape over this span, inherited by inner spans. See BoxStyle.cursor. */
	cursor?: Cursor;
	/** Whether the span and its inner spans take pointer events; see PointerEvents. */
	pointerEvents?: PointerEvents;
}

export interface SpanStyle extends BaseSpanStyle, StateStyles<BaseSpanStyle> {}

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

export const collapseSelectionSymbol = Symbol("pi-tui.dom.collapseSelection");
export const removingChildrenSymbol = Symbol("pi-tui.dom.removingChildren");

/** Something with a selection of its own: a text control, or the text of the page outside them. */
export interface SelectionHolder {
	/** Leaves nothing selected, and in a text control the caret where the selection ended. */
	[collapseSelectionSymbol](): void;
	/**
	 * Called right before the children of `parent` that `leaves` picks leave the document, while it still holds them, so
	 * that what is selected in them can move to where they were, as a browser moves a range. Some may be put back right
	 * away, as replaceChildren puts back the children passed to it again.
	 */
	[removingChildrenSymbol]?(parent: Element, leaves: (child: Element) => boolean): void;
}

/** Tells the selection of the document whose root is `root` that children of `parent` are about to leave it. */
export function removingChildren(root: Element, parent: Element, leaves: (child: Element) => boolean): void {
	root[layoutSymbol].extras?.selectionHolder?.[removingChildrenSymbol]?.(parent, leaves);
}

/**
 * Makes `holder` the one with the selection of the document whose root is `root`. A document has one selection, as a
 * page in a browser does, so what held it before loses its own.
 */
export function takeSelection(root: Element, holder: SelectionHolder): void {
	const extras = ensureExtras(root[layoutSymbol]);
	const previous = extras.selectionHolder;
	extras.selectionHolder = holder;
	if (previous !== holder) previous?.[collapseSelectionSymbol]();
}

export type InputModality = "keyboard" | "pointer";

export class LayoutExtras {
	/** Replaces the flex item style with a legacy stack entry, which components may change while they render. */
	sizing: StackSizing | undefined = undefined;
	/**
	 * The style as the element's owner set it, kept apart from LayoutNode.style, which has the states the element is in
	 * applied, once it sets styles for a state. Undefined while LayoutNode.style is that style itself.
	 */
	ownStyle: OwnedStyle | undefined = undefined;
	/** On a ScrollView: whether it draws no scroll bars and keeps no room for them, as its host draws them. */
	hideScrollbar?: boolean = undefined;
	host: DocumentHost | undefined = undefined;
	/** On a document root: its document. */
	document: TuiDocument | undefined = undefined;
	/** On a document root: whether something in the document changed since it was last laid out. */
	outdated = true;
	/** On a document root: whether it is being laid out, or its tree is being put together for a layout. */
	layingOut = false;
	/** On a document root: the size it was last given to lay out in, if it was. */
	size: { readonly width: number; readonly height: number } | undefined = undefined;
	/** On a document root: lays the document out again in the size it has, if it has one. */
	layOutAgain: (() => void) | undefined = undefined;
	/** On a document root: the element that has the focus and those around it, as of when they were last told. */
	focusPath: readonly Element[] = NO_CHILDREN;
	/**
	 * On a document root: what the user did last, which decides whether an element that gets the focus shows it. A key
	 * with Ctrl, Alt or Meta does not count.
	 */
	inputModality: InputModality = "keyboard";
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
	/** On a ScrollView: how many children in its flow have flexShrink, which it shrinks before it scrolls. */
	shrinkingChildren = 0;
	intrinsicWidthAt = NOT_MEASURED;
	intrinsicWidth = 0;
	/** In a view that scrolls sideways: the room at which nowrapWidth was measured, and what it is; see layout.ts. */
	nowrapWidthAt = NOT_MEASURED;
	nowrapWidth = 0;
	/** The columns by which text that does not wrap makes the element wider than the room it lays its content out in. */
	overhang = 0;
	/**
	 * Text that a copy puts before the box's text, when the selection takes that text from its start and also takes
	 * text from outside the box.
	 */
	copyPrefix: string | undefined = undefined;
	listeners: Listeners | undefined = undefined;
	/** On a document root: the elements shown in its top layer, the last shown on top. */
	topLayer: Element[] | undefined = undefined;
	/** On an element shown in the top layer: what had the focus before, which gets it back once the element is gone. */
	savedFocus: SavedFocus | undefined = undefined;
	/** On a document root: the element that currently holds keyboard focus. */
	activeElement: Element | null = null;
	/** On a document root: what selected something last, whether or not it still has a selection. */
	selectionHolder: SelectionHolder | null = null;
	/**
	 * On a document root: what the views scroll to once they are laid out again, in the order it was asked for: an
	 * element, or null for what has the focus by then.
	 */
	scrollRequests: Map<Element | null, ScrollAlignment> | undefined = undefined;
	/** On a document root: the elements that scrolled while they were laid out, to be told once the frame ends. */
	scrolledInLayout: Set<Element> | undefined = undefined;
	scrolledViews: Set<ScrollView> | undefined = undefined;
	resizeObservations: ResizeObservation[] | undefined = undefined;
	pendingResizeChecks: Set<Element> | undefined = undefined;
	resizeLeavers: WeakRef<Element>[] | undefined = undefined;
}

export interface ResizeObservation {
	readonly link: { observer: ResizeObserver | undefined };
	readonly order: number;
	width: number | undefined;
	height: number | undefined;
}

const HIDDEN = 1;
const INLINE = 2;
const DIRTY = 4;
const TOP_LAYER = 8;
const ABSOLUTE = 16;
const INSET = 32;
const FOCUSABLE = 64;
const AUTO_FOCUS = 128;
const SHRINKS = 256;
const SIDEWAYS = 512;
const OBSERVED = 1024;
const OBSERVED_WITHIN = 2048;
const CONNECTED = 4096;
const NOT_TABBABLE = 8192;
const GUTTER = 16384;
const FOCUS_WITHIN = 32768;
const HOVERED = 65536;
const FOCUS_VISIBLE = 131072;
const ACTIVE = 262144;

/** The styles of the states an element can be in, from the one that gives way to the others to the one that wins. */
const STATE_STYLES: readonly (readonly [key: keyof StateStyles<unknown>, flag: number])[] = [
	["&:focus-within", FOCUS_WITHIN],
	["&:hover", HOVERED],
	["&:focus-visible", FOCUS_VISIBLE],
	["&:active", ACTIVE],
];

type NodeStyle = BaseScrollStyle & CharStyle & Pick<BaseTextBlockStyle, "textWrap" | "textOverflow" | "lineClamp">;

export class LayoutNode {
	parent: Element | null = null;
	children: readonly Element[] = NO_CHILDREN;
	/** The style the element is laid out and painted with: what it sets, with the styles of the states it is in applied. */
	style: NodeStyle = {};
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

	/** Whether the style sets flexShrink above 0, for which a ScrollView counts the element in its shrinkingChildren. */
	get shrinks(): boolean {
		return (this.flags & SHRINKS) !== 0;
	}

	set shrinks(shrinks: boolean) {
		this.flags = shrinks ? this.flags | SHRINKS : this.flags & ~SHRINKS;
	}

	/** Whether the element's content was laid out as that of a ScrollView whose overflowX is "auto"; see syncSideways(). */
	get sideways(): boolean {
		return (this.flags & SIDEWAYS) !== 0;
	}

	set sideways(sideways: boolean) {
		this.flags = sideways ? this.flags | SIDEWAYS : this.flags & ~SIDEWAYS;
	}

	get mayBeObserved(): boolean {
		return (this.flags & OBSERVED) !== 0;
	}

	set mayBeObserved(observed: boolean) {
		this.flags = observed ? this.flags | OBSERVED : this.flags & ~OBSERVED;
	}

	get mayHoldObserved(): boolean {
		return (this.flags & OBSERVED_WITHIN) !== 0;
	}

	set mayHoldObserved(mayHoldObserved: boolean) {
		this.flags = mayHoldObserved ? this.flags | OBSERVED_WITHIN : this.flags & ~OBSERVED_WITHIN;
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

	get tabbable(): boolean {
		return (this.flags & NOT_TABBABLE) === 0;
	}

	set tabbable(tabbable: boolean) {
		this.flags = tabbable ? this.flags & ~NOT_TABBABLE : this.flags | NOT_TABBABLE;
	}

	/** Whether the element was told that it is in a document, or is about to be. */
	get connected(): boolean {
		return (this.flags & CONNECTED) !== 0;
	}

	set connected(connected: boolean) {
		this.flags = connected ? this.flags | CONNECTED : this.flags & ~CONNECTED;
	}

	/** On a ScrollView: whether its last layout kept a column for the scroll bar down its side. */
	get gutter(): boolean {
		return (this.flags & GUTTER) !== 0;
	}

	set gutter(gutter: boolean) {
		this.flags = gutter ? this.flags | GUTTER : this.flags & ~GUTTER;
	}

	/** Whether the element is in a state, one of the flags of STATE_STYLES. */
	isIn(state: number): boolean {
		return (this.flags & state) !== 0;
	}

	/** Puts the element in a state or takes it out of it, and returns whether that changed anything. */
	setState(state: number, on: boolean): boolean {
		if (this.isIn(state) === on) return false;
		this.flags = on ? this.flags | state : this.flags & ~state;
		return true;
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
const SHRINKING_CHILD = 4;

/** Which counts of a `parent` the element is in: ABSOLUTE_CHILD, DISPLACED_CHILD and SHRINKING_CHILD bits. */
function childKinds(element: Element, parent: Element): number {
	const node = element[layoutSymbol];
	if (node.topLayer) return 0;
	if (node.absolute) return ABSOLUTE_CHILD | DISPLACED_CHILD;
	const shrinks = node.shrinks && parent instanceof ScrollView;
	return (node.inset || overflows(element) ? DISPLACED_CHILD : 0) | (shrinks ? SHRINKING_CHILD : 0);
}

/** Moves a child of the box from the counts of its `from` kinds to those of its `to` kinds. */
function recount(box: Element, from: number, to: number): void {
	if (from === to) return;
	const node = box[layoutSymbol];
	const { parent } = node;
	const before = parent ? childKinds(box, parent) : 0;
	const extras = ensureExtras(node);
	extras.absoluteChildren += Number((to & ABSOLUTE_CHILD) !== 0) - Number((from & ABSOLUTE_CHILD) !== 0);
	extras.displacedChildren += Number((to & DISPLACED_CHILD) !== 0) - Number((from & DISPLACED_CHILD) !== 0);
	extras.shrinkingChildren += Number((to & SHRINKING_CHILD) !== 0) - Number((from & SHRINKING_CHILD) !== 0);
	if (parent) recount(parent, before, childKinds(box, parent));
}

/** Counts the children of the box again, for a caller that put them in its array itself. */
export function recountChildren(box: Box): void {
	const node = box[layoutSymbol];
	let absolute = 0;
	let displaced = 0;
	let shrinking = 0;
	for (const child of node.children) {
		const kinds = childKinds(child, box);
		if ((kinds & ABSOLUTE_CHILD) !== 0) absolute++;
		if ((kinds & DISPLACED_CHILD) !== 0) displaced++;
		if ((kinds & SHRINKING_CHILD) !== 0) shrinking++;
	}
	const { extras, parent } = node;
	const { absoluteChildren = 0, displacedChildren = 0, shrinkingChildren = 0 } = extras ?? {};
	if (absolute === absoluteChildren && displaced === displacedChildren && shrinking === shrinkingChildren) return;
	const before = parent ? childKinds(box, parent) : 0;
	const counted = ensureExtras(node);
	counted.absoluteChildren = absolute;
	counted.displacedChildren = displaced;
	counted.shrinkingChildren = shrinking;
	if (parent) recount(parent, before, childKinds(box, parent));
}

export interface LayoutHooks {
	beforeLayout?(rect: Rect): void;
	/** Called when the element got the focus. */
	tookFocus?(): void;
	/** Called when the element lost the focus, before it is sent blur. */
	lostFocus?(): void;
	/** On a text control: scrolls its text to the caret. */
	scrollToCaret?(): void;
	/**
	 * On a text control: the cell of the caret, from the control's top left corner, or undefined while its text is not
	 * laid out or scrolled away from the caret. Any other element shows the focus as a whole.
	 */
	caretCell?(): Rect | undefined;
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
}

type SavedFocus =
	| { readonly kind: "element"; readonly element: Element; readonly fallback: (() => void) | undefined }
	| { readonly kind: "host"; readonly restore: () => void }
	| { readonly kind: "none" };

export interface TopLayerHooks extends BoxHooks {
	/** Whether the element makes everything under it inert and fades it while it shows, as a modal dialog does. */
	readonly modal?: boolean;
	/** Whether the element belongs to the host, not to the page: a press on the page leaves the focus in it alone. */
	readonly ownedByHost?: boolean;
	/** Where the element goes in a viewport of `columns` by `rows`, or undefined when it does not show this frame. */
	placeInTopLayer(columns: number, rows: number): Rect | undefined;
	/**
	 * Called after the element left its document and was taken out of the top layer, to close it without sending
	 * events, as a browser does.
	 */
	leaveTopLayer(): void;
}

export function topLayerHooksOf(layer: Element): TopLayerHooks {
	return layer[hooksSymbol] as TopLayerHooks;
}

export function createDocumentRoot(host: DocumentHost): Box {
	const root = new Box();
	ensureExtras(root[layoutSymbol]).host = host;
	root[layoutSymbol].connected = true;
	return root;
}

/** The documents of the screens that run, the last one started last, which elements out of every document belong to. */
const runningDocuments: TuiDocument[] = [];

/** Makes the document the one that elements out of every document belong to, from when its screen starts. */
export function startDocument(document: TuiDocument): void {
	stopDocument(document);
	runningDocuments.push(document);
}

export function stopDocument(document: TuiDocument): void {
	const index = runningDocuments.indexOf(document);
	if (index >= 0) runningDocuments.splice(index, 1);
}

/**
 * Lays the document of the element out if something in it changed since its last layout, for a caller about to read
 * where elements are, as a browser does when a script reads a size. Does nothing while the document is being laid out.
 */
export function ensureFreshLayout(element: Element): void {
	// The elements of a component get into the document as its screen lays them out, so one in no document may be about to.
	const root = element.ownerDocument?.root;
	const extras = root?.[layoutSymbol].extras;
	if (!extras || extras.layingOut) return;
	extras.host?.flushLayout?.();
	// A host in the middle of a frame leaves the layout alone, and so does one that does not lay out by itself.
	if (extras.outdated && rootOf(element) === root) extras.layOutAgain?.();
}

export function hostOf(element: Element): DocumentHost | undefined {
	return rootOf(element)[layoutSymbol].extras?.host;
}

export function rootOf(element: Element): Element {
	let top = element;
	for (let { parent } = element[layoutSymbol]; parent; parent = parent[layoutSymbol].parent) top = parent;
	return top;
}

/** Whether user-select of `start` or its closest ancestor that sets it allows selecting text. */
export function selectableWithin(start: Element | null): boolean {
	for (let parent = start; parent; parent = parent.parentElement) {
		const value = parent[layoutSymbol].style.userSelect;
		if (value !== undefined) return value !== "none";
	}
	return true;
}

export function takesPointerBy(value: PointerEvents | undefined, inherited: boolean): boolean {
	return value === undefined ? inherited : value !== "none";
}

export function takesPointer(element: Element): boolean {
	for (let at: Element | null = element; at; at = at.parentElement) {
		const value = at[layoutSymbol].style.pointerEvents;
		if (value !== undefined) return value !== "none";
	}
	return true;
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
	for (let current: Element | null = element; current; current = current.parentElement) {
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
	for (let current: Element | null = element; current; current = current.parentElement) {
		if (current[layoutSymbol].topLayer) return current;
	}
	return undefined;
}

export function topModalOf(root: Element): Element | undefined {
	const stack = root[layoutSymbol].extras?.topLayer;
	return stack?.[topModalIndexOf(stack)];
}

function topModalIndexOf(stack: readonly Element[]): number {
	return stack.findLastIndex((layer) => topLayerHooksOf(layer).modal === true && rendered(layer));
}

/** Whether `element` is focusable, shown in a document, and not inside an inert subtree below a modal dialog. */
export function canFocusElement(element: Element): boolean {
	if (!element[layoutSymbol].focusable) return false;
	let root = element;
	let nearestLayer: Element | undefined;
	for (let current: Element | null = element; current; current = current.parentElement) {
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
	const topModalIndex = topModalIndexOf(stack);
	if (topModalIndex < 0) return true;
	if (!nearestLayer) return false;
	return stack.indexOf(nearestLayer) >= topModalIndex;
}

/** Whether the element itself has the focus of its document. */
export function isFocusedElement(element: Element): boolean {
	return rootOf(element)[layoutSymbol].extras?.activeElement === element;
}

/**
 * Records what the user did last in the document whose root is `root`; see LayoutExtras.inputModality. The keyboard makes
 * the element that has the focus show it, though a press gave it the focus.
 */
export function setInputModality(root: Element, modality: InputModality): void {
	const { extras } = root[layoutSymbol];
	if (!extras) return;
	extras.inputModality = modality;
	if (modality === "keyboard" && extras.activeElement) setState(extras.activeElement, FOCUS_VISIBLE, true);
}

export function setHovered(element: Element, hovered: boolean): void {
	setState(element, HOVERED, hovered);
}

/** Whether the pointer is over the element, as it was last told, and the element has not left its document since. */
export function isHovered(element: Element): boolean {
	return element[layoutSymbol].isIn(HOVERED);
}

export function setActive(element: Element, active: boolean): void {
	setState(element, ACTIVE, active);
}

/** Whether the main button is down on the element, which has not left its document since. */
export function isActive(element: Element): boolean {
	return element[layoutSymbol].isIn(ACTIVE);
}

function setState(element: Element, state: number, on: boolean): void {
	if (element[layoutSymbol].setState(state, on)) refreshStyle(element);
}

/**
 * Tells the elements around the one that has the focus that it is in them, and those it left that it is not. Whatever
 * changes activeElement calls it, or puts the element that has the focus in another place without taking it out of the
 * document.
 */
export function syncFocusPath(extras: LayoutExtras): void {
	const { activeElement, focusPath: previous } = extras;
	if (activeElement === null && previous.length === 0) return;
	const path: Element[] = [];
	for (let at = activeElement; at; at = at.parentElement) path.push(at);
	extras.focusPath = path;
	for (const element of previous) if (!path.includes(element)) setState(element, FOCUS_WITHIN, false);
	for (const element of path) setState(element, FOCUS_WITHIN, true);
}

/** Makes the element the one that has the focus, or none, before anything is told of it. */
function setActiveElement(extras: LayoutExtras, element: Element | null): void {
	const previous = extras.activeElement;
	extras.activeElement = element;
	if (previous) setState(previous, FOCUS_VISIBLE, false);
	if (element) {
		// As in a browser, a field that takes text always shows that it has the focus.
		const takesText = element[hooksSymbol]?.caretCell !== undefined;
		setState(element, FOCUS_VISIBLE, takesText || extras.inputModality === "keyboard");
	}
	syncFocusPath(extras);
}

/** Moves the focus to an element without scrolling to it; false when the element has it already, or may not have it. */
export function giveFocus(element: Element): boolean {
	if (!canFocusElement(element)) return false;
	const root = rootOf(element);
	const extras = ensureExtras(root[layoutSymbol]);
	const previous = extras.activeElement;
	if (previous === element) return false;
	setActiveElement(extras, element);
	extras.scrollRequests?.delete(null);
	extras.host?.onDomFocusChange?.(element);
	extras.host?.requestRender();
	if (previous !== null && rootOf(previous) === root) tellFocusLeft(previous, element);
	if (extras.activeElement === element) {
		dispatchEvent(element, new TuiFocusEvent("focus", previous));
		dispatchEvent(element, new TuiFocusEvent("focusin", previous));
	}
	if (extras.activeElement !== element) return false;
	element[hooksSymbol]?.tookFocus?.();
	return true;
}

export function clearActiveElement(root: Element, fireEvents = false): void {
	const extras = root[layoutSymbol].extras;
	const previous = extras?.activeElement ?? null;
	if (!extras || previous === null) return;
	setActiveElement(extras, null);
	extras.host?.onDomFocusChange?.(null);
	extras.host?.requestRender();
	if (fireEvents) tellFocusLeft(previous, null);
}

function tellFocusLeft(element: Element, next: Element | null): void {
	element[hooksSymbol]?.lostFocus?.();
	dispatchEvent(element, new TuiFocusEvent("blur", next));
	dispatchEvent(element, new TuiFocusEvent("focusout", next));
}

/**
 * Moves the focus where Tab, or Shift+Tab when `backward`, takes it: to the next tabbable element after the one that has
 * it, in the order of the document, and around from the last to the first. An open modal dialog keeps it inside. Returns
 * whether it moved.
 */
export function moveFocusByTab(root: Element, backward: boolean): boolean {
	const active = root[layoutSymbol].extras?.activeElement ?? null;
	const stops: Element[] = [];
	// How many stops come before the active element, and how many up to it.
	let before = 0;
	let upTo = 0;
	const visit = (element: Element): void => {
		const node = element[layoutSymbol];
		if (node.hidden) return;
		if (element === active) before = stops.length;
		if (node.focusable && node.tabbable && canFocusElement(element)) stops.push(element);
		if (element === active) upTo = stops.length;
		for (const child of childrenNow(element)) visit(child);
	};
	visit(topModalOf(root) ?? root);
	const next = stops.at(backward ? before - 1 : upTo % stops.length);
	if (next === undefined || next === active) return false;
	next.focus();
	return true;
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

function currentFocus(root: Element): SavedFocus {
	const extras = root[layoutSymbol].extras;
	const restore = extras?.host?.captureLegacyFocus?.();
	if (extras?.activeElement) return { kind: "element", element: extras.activeElement, fallback: restore };
	return restore ? { kind: "host", restore } : { kind: "none" };
}

/** Puts an element of the document on top of its top layer, and remembers what has the focus for when it leaves. */
export function showInTopLayer(layer: Element): void {
	const root = rootOf(layer);
	ensureExtras(layer[layoutSymbol]).savedFocus = currentFocus(root);
	topLayerOf(root).push(layer);
	outdate(root);
}

/** Closes an element of the top layer, and with `hadFocus` gives the focus back to what had it before. */
export function hideFromTopLayer(layer: Element, hadFocus: boolean): void {
	const root = rootOf(layer);
	const saved = takeOutOfTopLayer(root, layer);
	hostOf(layer)?.requestRender();
	topLayerHooksOf(layer).leaveTopLayer();
	if (hadFocus) restoreFocus(root, saved);
}

/**
 * Returns what gets the focus back from the layer. The layers that would give it back to something in this one get
 * that instead.
 */
function takeOutOfTopLayer(root: Element, layer: Element): SavedFocus {
	const extras = ensureExtras(layer[layoutSymbol]);
	const saved = extras.savedFocus ?? { kind: "none" };
	extras.savedFocus = undefined;
	const stack = topLayerOf(root);
	const index = stack.indexOf(layer);
	if (index >= 0) stack.splice(index, 1);
	outdate(root);
	for (const other of stack) {
		const otherExtras = ensureExtras(other[layoutSymbol]);
		const target = otherExtras.savedFocus;
		if (target?.kind === "element" && nearestTopLayerOf(target.element) === layer) otherExtras.savedFocus = saved;
	}
	return saved;
}

function restoreFocus(root: Element, saved: SavedFocus): void {
	clearActiveElement(root, true);
	if (saved.kind === "element") {
		if (canFocusElement(saved.element)) {
			giveFocus(saved.element);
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

/**
 * Takes the elements that are no longer in the document out of its top layer, after a removal from it, and the focus
 * from one that left. As in a browser, nothing gets the focus then, not even what had it before a dialog that left
 * opened, and neither blur nor close is sent: only closing a dialog or a popover gives the focus back.
 */
export function leaveTopLayerIfRemoved(root: Element): void {
	const stack = root[layoutSymbol].extras?.topLayer;
	if (stack && stack.length > 0) {
		for (const layer of stack.filter((shown) => rootOf(shown) !== root).reverse()) {
			takeOutOfTopLayer(root, layer);
			topLayerHooksOf(layer).leaveTopLayer();
		}
	}
	dropLostFocus(root);
}

/**
 * Takes the focus from an element that can no longer have it, once it is hidden or out of the document. An element that
 * is out of the document gets no blur event.
 */
export function dropLostFocus(root: Element): void {
	const active = root[layoutSymbol].extras?.activeElement ?? null;
	if (active !== null && !canFocusElement(active)) clearActiveElement(root, rootOf(active) === root);
}

/** Sends the event to the target and its ancestors; returns false when a listener cancelled it. */
export function dispatchEvent(target: Element, event: TuiEvent<unknown, unknown>): boolean {
	return dispatch(target, event, (element) => element[layoutSymbol].extras?.listeners);
}

/** Sends the element's scroll event when the frame ends, since a listener may not change the document during a layout. */
export function reportScrollAfterFrame(element: Element): void {
	const { extras } = rootOf(element)[layoutSymbol];
	if (extras?.host) (extras.scrolledInLayout ??= new Set()).add(element);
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
		if (node.topLayer) return outdate(rootOf(parent));
		node = parent[layoutSymbol];
		node.firstDirtyChild = Math.min(node.firstDirtyChild, node.children.lastIndexOf(child));
		markDirty(node);
		child = parent;
	}
	return outdate(child);
}

/** Marks a document to be laid out again before anything reads where its elements are, and returns its host, if any. */
export function outdate(root: Element): DocumentHost | undefined {
	const { extras } = root[layoutSymbol];
	if (extras?.host) extras.outdated = true;
	return extras?.host;
}

function markDirty(node: LayoutNode): void {
	node.dirty = true;
	node.naturalHeightAt = NOT_MEASURED;
	if (!node.extras) return;
	node.extras.intrinsicWidthAt = NOT_MEASURED;
	node.extras.nowrapWidthAt = NOT_MEASURED;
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
	"userSelect",
	"cursor",
	"pointerEvents",
]);

/** Styles that decide which of its children a box counts; see childKinds(). */
const COUNTED_STYLES: ReadonlySet<PropertyKey> = new Set([
	"position",
	"top",
	"right",
	"bottom",
	"left",
	"flexShrink",
]);

export const styleChangedSymbol = Symbol("pi-tui.dom.styleChanged");

const ownerSymbol = Symbol("pi-tui.dom.owner");

interface OwnedStyle extends BoxStyle {
	readonly [ownerSymbol]: Element;
}

/** The properties each shorthand sets, which setting or removing the shorthand clears, as in CSS. */
const LONGHANDS: ReadonlyMap<PropertyKey, readonly PropertyKey[]> = new Map([
	["gap", ["rowGap", "columnGap"]],
	["borderStyle", ["borderTopStyle", "borderRightStyle", "borderBottomStyle", "borderLeftStyle"]],
	["borderColor", ["borderTopColor", "borderRightColor", "borderBottomColor", "borderLeftColor"]],
]);

function isStyleColor(value: unknown): value is StyleColor {
	if (typeof value !== "object" || value === null) return false;
	const kind = (value as { readonly kind?: unknown }).kind;
	return (
		kind === "theme" || kind === "alpha" || kind === "mix" || kind === "rgb" || kind === "indexed" || kind === "oklch"
	);
}

function sameStyleColor(color: StyleColor, other: StyleColor): boolean {
	if (color === other) return true;
	if (color.kind === "theme") return other.kind === "theme" && color.name === other.name;
	if (color.kind === "indexed") return other.kind === "indexed" && color.index === other.index;
	if (color.kind === "rgb") {
		return other.kind === "rgb" && color.r === other.r && color.g === other.g && color.b === other.b;
	}
	if (color.kind === "oklch") {
		const { l, c, h } = color;
		return other.kind === "oklch" && Object.is(l, other.l) && Object.is(c, other.c) && Object.is(h, other.h);
	}
	if (color.kind === "mix") {
		return (
			other.kind === "mix" &&
			Object.is(color.ratio, other.ratio) &&
			sameStyleColor(color.a, other.a) &&
			sameStyleColor(color.b, other.b)
		);
	}
	return other.kind === "alpha" && Object.is(color.alpha, other.alpha) && sameStyleColor(color.color, other.color);
}

export function sameStyleValue(prev: unknown, next: unknown): boolean {
	if (Object.is(prev, next)) return true;
	return isStyleColor(prev) && isStyleColor(next) && sameStyleColor(prev, next);
}

/** The styles that take no negative number, as in a browser. */
const NOT_NEGATIVE: ReadonlySet<PropertyKey> = new Set<keyof BaseBoxStyle>([
	"width",
	"height",
	"minWidth",
	"minHeight",
	"maxWidth",
	"maxHeight",
	"flexBasis",
	"paddingTop",
	"paddingRight",
	"paddingBottom",
	"paddingLeft",
	"gap",
	"rowGap",
	"columnGap",
]);

/** Whether a style ignores the value and keeps the one it has, as in a browser. Undefined is valid and unsets it. */
function isInvalidStyle(key: PropertyKey, value: unknown): boolean {
	if (Number.isNaN(value) || (typeof value === "number" && value < 0 && NOT_NEGATIVE.has(key))) return true;
	const takesColor = typeof key === "string" && (key === "color" || key.endsWith("Color"));
	return takesColor && value !== undefined && !isStyleColor(value);
}

const notifyingHandler: ProxyHandler<OwnedStyle> = {
	set(target, key, value) {
		if (isInvalidStyle(key, value)) return true;
		const owner = target[ownerSymbol];
		if (isStateKey(key)) {
			ensureExtras(owner[layoutSymbol]).ownStyle = target;
			Reflect.set(target, key, stateStyle(owner, value));
			refreshStyle(owner);
		} else if (hasOwnStyle(owner)) {
			setIn(target, key, value);
			refreshStyle(owner);
		} else {
			clearLonghands(target, key);
			if (!sameStyleValue(Reflect.get(target, key), value)) {
				Reflect.set(target, key, value);
				owner[styleChangedSymbol](key);
			}
		}
		return true;
	},
	deleteProperty(target, key) {
		const owner = target[ownerSymbol];
		if (hasOwnStyle(owner)) {
			deleteIn(target, key);
			refreshStyle(owner);
		} else {
			clearLonghands(target, key);
			removeStyle(target, key);
		}
		return true;
	},
};

/** Handles the styles an element sets for one of its states, which have no effect of their own. */
const stateHandler: ProxyHandler<OwnedStyle> = {
	set(target, key, value) {
		setIn(target, key, value);
		refreshStyle(target[ownerSymbol]);
		return true;
	},
	deleteProperty(target, key) {
		deleteIn(target, key);
		refreshStyle(target[ownerSymbol]);
		return true;
	},
};

function isStateKey(key: PropertyKey): key is keyof StateStyles<unknown> {
	return key === "&:hover" || key === "&:focus-within" || key === "&:focus-visible" || key === "&:active";
}

function hasOwnStyle(element: Element): boolean {
	return element[layoutSymbol].extras?.ownStyle !== undefined;
}

/** A copy of the styles set for a state, which applies again whatever changes in it, or undefined for no styles. */
function stateStyle(owner: Element, styles: unknown): BoxStyle | undefined {
	if (typeof styles !== "object" || styles === null) return undefined;
	const copy: BoxStyle = {};
	for (const [key, value] of Object.entries(styles)) setIn(copy, key, value);
	attachOwner(copy, owner);
	return new Proxy(copy, stateHandler);
}

function setIn(styles: BoxStyle, key: PropertyKey, value: unknown): void {
	if (isInvalidStyle(key, value)) return;
	for (const longhand of LONGHANDS.get(key) ?? []) Reflect.deleteProperty(styles, longhand);
	Reflect.set(styles, key, value);
}

function deleteIn(styles: BoxStyle, key: PropertyKey): void {
	for (const longhand of LONGHANDS.get(key) ?? []) Reflect.deleteProperty(styles, longhand);
	Reflect.deleteProperty(styles, key);
}

/**
 * Works the style of the element out again from its own and those of the states it is in, and lays out or repaints what
 * changes with it. An element that sets no styles for its states has nothing to work out.
 */
function refreshStyle(element: Element): void {
	const node = element[layoutSymbol];
	const own = node.extras?.ownStyle;
	if (own === undefined) return;
	const previous = node.style;
	const next: BoxStyle = {};
	let states = false;
	for (const [key, value] of Object.entries(own)) {
		if (!isStateKey(key)) Reflect.set(next, key, value);
		else if (value !== undefined) states = true;
	}
	for (const [key, state] of STATE_STYLES) {
		const styles = own[key];
		if (styles === undefined || !node.isIn(state)) continue;
		for (const [name, value] of Object.entries(styles)) if (value !== undefined) setIn(next, name, value);
	}
	if (states) node.style = next;
	else {
		node.style = own;
		node.extras!.ownStyle = undefined;
	}
	for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
		if (isStateKey(key) || sameStyleValue(Reflect.get(previous, key), Reflect.get(next, key))) continue;
		element[styleChangedSymbol](key);
	}
}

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

/** The callbacks each element is owed for entering (true) and leaving (false) a document, in the order it did. */
const reactions = new Map<Element, boolean[]>();
/** The elements owed a callback since the last change to the tree that called them. */
let reacting: Element[] = [];
/** How many changes to the tree are under way, one inside the other. The outermost calls the callbacks once it is done. */
let treeChanges = 0;

/**
 * Runs a change to the tree, and calls the callbacks of the elements that entered or left a document once it is done, as
 * a browser does before the method that changed the tree returns: what they do cannot get in the way of the change.
 */
export function changingTree<Result>(change: () => Result): Result {
	treeChanges++;
	try {
		return change();
	} finally {
		treeChanges--;
		runReactions();
	}
}

function react(element: Element, connected: boolean): void {
	const owed = reactions.get(element);
	if (owed) owed.push(connected);
	else reactions.set(element, [connected]);
	reacting.push(element);
}

/**
 * Calls the callbacks owed since the last change. One that changes the tree itself has only the elements it moved
 * called before that change returns, each with all it is owed, and the others wait until it is done, as in a browser.
 */
function runReactions(): void {
	if (treeChanges > 0 || reacting.length === 0) return;
	const elements = reacting;
	reacting = [];
	for (const element of elements) {
		const owed = reactions.get(element);
		for (let connected = owed?.shift(); connected !== undefined; connected = owed?.shift()) {
			try {
				if (connected) element.connectedCallback();
				else element.disconnectedCallback();
			} catch (error) {
				reportCallbackError(error);
			}
		}
		reactions.delete(element);
	}
}

/** Calls connectedCallback() on an element that was put in a document, and on those in it, parents first. */
export function notifyConnected(element: Element): void {
	if (hostOf(element) === undefined) return;
	enteredDocument(element);
	runReactions();
}

/** Calls disconnectedCallback() on an element that was taken out of its document, and on those in it, parents first. */
export function notifyDisconnected(element: Element): void {
	leftDocument(element);
	runReactions();
}

function enteredDocument(element: Element): void {
	const node = element[layoutSymbol];
	if (node.connected) return;
	node.connected = true;
	if (element.connectedCallback !== Element.prototype.connectedCallback) react(element, true);
	for (const child of childrenNow(element)) enteredDocument(child);
}

function leftDocument(element: Element): void {
	const node = element[layoutSymbol];
	if (!node.connected) return;
	node.connected = false;
	setState(element, HOVERED, false);
	setState(element, ACTIVE, false);
	if (element.disconnectedCallback !== Element.prototype.disconnectedCallback) react(element, false);
	for (const child of childrenNow(element)) {
		// A bridge that moved a child to another box leaves it in the children of the one it took it from.
		if (child[layoutSymbol].parent === element) leftDocument(child);
	}
}

/** The element's children. One of text has them in its node only once they were asked for, and any other always does. */
function childrenNow(element: Element): readonly Element[] {
	const { children } = element[layoutSymbol];
	return children === NO_CHILDREN && !(element instanceof Box) && "append" in element ? element.children : children;
}

/** Takes the element out of its parent's children, and returns the host of the document it leaves, if any. */
export function detach(element: Element): DocumentHost | undefined {
	const node = element[layoutSymbol];
	const parent = node.parent;
	if (!parent) return undefined;
	const root = rootOf(parent);
	removingChildren(root, parent, (child) => child === element);
	const siblings = ensureChildArray(parent);
	const index = siblings.lastIndexOf(element);
	siblings.splice(index, 1);
	node.parent = null;
	node.rect = EMPTY_RECT;
	recount(parent, childKinds(element, parent), 0);
	const host = childrenChanged(parent, index);
	leftWithObservations(element, root);
	leaveTopLayerIfRemoved(root);
	leftDocument(element);
	runReactions();
	return host;
}

/** Puts an element without a parent at `index` among the box's children, and returns the host of its document. */
export function insertChild(box: Box, element: Element, index: number): DocumentHost | undefined {
	const node = box[layoutSymbol];
	if (node.children === NO_CHILDREN) node.children = [element];
	else ensureChildArray(box).splice(index, 0, element);
	element[layoutSymbol].parent = box;
	markContainsPolled(box, element);
	enteredWithObservations(element, box);
	recount(box, 0, childKinds(element, box));
	const host = childrenChanged(box, index);
	if (node.connected) {
		enteredDocument(element);
		runReactions();
	}
	return host;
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
		enteredWithObservations(element, box);
		recount(box, 0, childKinds(element, box));
	}
	const host = childrenChanged(box, index);
	if (node.connected) {
		for (const element of elements) enteredDocument(element);
		runReactions();
	}
	return host;
}

export function queueResizeCheck(element: Element): void {
	const extras = rootOf(element)[layoutSymbol].extras;
	if (extras?.host === undefined) return;
	extras.pendingResizeChecks ??= new Set();
	extras.pendingResizeChecks.add(element);
}

export function forEachObserved(element: Element, visit: (observed: Element) => void): boolean {
	const node = element[layoutSymbol];
	let found = false;
	if (node.mayBeObserved) {
		visit(element);
		found = true;
	}
	if (!node.mayHoldObserved) return found;
	let within = false;
	for (const child of node.children) {
		const childNode = child[layoutSymbol];
		if ((childNode.mayBeObserved || childNode.mayHoldObserved) && forEachObserved(child, visit)) within = true;
	}
	if (!within) node.mayHoldObserved = false;
	return found || within;
}

export function markObservedWithin(parent: Element | null): void {
	for (let ancestor = parent; ancestor && !ancestor[layoutSymbol].mayHoldObserved; ancestor = ancestor.parentElement) {
		ancestor[layoutSymbol].mayHoldObserved = true;
	}
}

export function enteredWithObservations(element: Element, parent: Element): void {
	const node = element[layoutSymbol];
	if (!node.mayBeObserved && !node.mayHoldObserved) return;
	markObservedWithin(parent);
	if (rootOf(parent)[layoutSymbol].extras?.host === undefined) return;
	forEachObserved(element, queueResizeCheck);
}

export function leftWithObservations(element: Element, root: Element): void {
	const node = element[layoutSymbol];
	if (!node.mayBeObserved && !node.mayHoldObserved) return;
	const extras = root[layoutSymbol].extras;
	if (extras?.host === undefined) return;
	forEachObserved(element, (observed) => {
		extras.pendingResizeChecks?.delete(observed);
		extras.resizeLeavers ??= [];
		extras.resizeLeavers.push(new WeakRef(observed));
	});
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
	for (let node: Element | null = box; node && !node[layoutSymbol].extras?.containsPolled; node = node.parentElement) {
		ensureExtras(node[layoutSymbol]).containsPolled = true;
	}
}

function assertCanContain(box: Box, element: Element): void {
	if (element[layoutSymbol].extras?.host) throw new Error("The document root cannot be moved");
	if (element[layoutSymbol].inline) throw new Error("A Span can only be put in a TextBlock or a Span");
	for (let ancestor: Element | null = box; ancestor; ancestor = ancestor.parentElement) {
		if (ancestor === element) throw new Error("An element cannot be inserted into itself or its descendants");
	}
}

type ElementStyle = FlexItemStyle & CharStyle & Pick<BaseBoxStyle, "userSelect" | "cursor" | "pointerEvents">;

export const placedRectSymbol = Symbol("pi-tui.dom.placedRect");

/** The box around an element that is to get siblings, or null for one without a parent. */
function parentAround(element: Element): Box | null {
	if (element[layoutSymbol].extras?.host) throw new Error("The document root cannot have siblings");
	return element.parentElement as Box | null;
}

/** The first child of the box from `index` on that is not one of `elements`, which are about to move. */
function childStaying(box: Box, index: number, elements: readonly Element[]): Element | null {
	const { children } = box[layoutSymbol];
	for (let at = index; at < children.length; at++) if (!elements.includes(children[at]!)) return children[at]!;
	return null;
}

/** Each element once, where it is last. */
function distinct(elements: readonly BlockChild[]): readonly BlockChild[] {
	if (elements.length < 2 || new Set(elements).size === elements.length) return elements;
	return elements.filter((element, index) => elements.lastIndexOf(element) === index);
}

/** Puts the elements before a child of the box that is not one of them, or last, moving them out of where they are. */
function insertBeforeChild(box: Box, elements: readonly BlockChild[], next: Element | null): void {
	for (const element of elements) assertCanContain(box, element);
	changingTree(() => {
		for (const element of elements) detach(element)?.requestRender();
		const { children } = box[layoutSymbol];
		let index = next === null ? children.length : children.indexOf(next);
		for (const element of distinct(elements)) insertChild(box, element, index++)?.requestRender();
	});
}

export abstract class Element {
	/** @internal */
	declare readonly [hooksSymbol]?: LayoutHooks;
	/** @internal */
	readonly [layoutSymbol] = new LayoutNode();
	/** The types of the events the element sends, by name; see eventMap. */
	declare readonly [eventMap]: ElementEventMap;
	/** The styles the element sets. As in a browser, one set to a value that is not valid, such as NaN, stays as it is. */
	readonly style: ElementStyle & StateStyles<ElementStyle> = notifyingStyle(this, this[layoutSymbol].style);

	/** The element this one is a child of, or null for one without a parent and for the root of a document. */
	get parentElement(): Element | null {
		return this[layoutSymbol].parent;
	}

	/**
	 * The document the element is in. An element out of every document belongs to the one of the TuiDomScreen that runs,
	 * the last one started if there are several, as an element belongs to the page that made it in a browser. Null when
	 * none runs.
	 */
	get ownerDocument(): TuiDocument | null {
		return rootOf(this)[layoutSymbol].extras?.document ?? runningDocuments.at(-1) ?? null;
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

	/**
	 * Called when the element enters a document, itself or in something that does, once the method that put it there is
	 * done, and right before that returns: the element is in its place and those around it were called before it. An
	 * element that moves within a document leaves it first. Does nothing unless a component overrides it.
	 */
	connectedCallback(): void {}

	/** Called when the element left its document, as connectedCallback() is when it enters one. */
	disconnectedCallback(): void {}

	get hidden(): boolean {
		return this[layoutSymbol].hidden;
	}

	set hidden(hidden: boolean) {
		const node = this[layoutSymbol];
		if (node.hidden === hidden) return;
		node.hidden = hidden;
		invalidateLayout(this)?.requestRender();
		if (hidden) dropLostFocus(rootOf(this));
	}

	/**
	 * Whether the element can have the focus, as tabindex="-1" makes it in a browser: a press on it, or in it on
	 * something that is not focusable, gives it the focus. An Input, a TextArea and a Dialog are from the start.
	 */
	get focusable(): boolean {
		return this[layoutSymbol].focusable;
	}

	set focusable(focusable: boolean) {
		const node = this[layoutSymbol];
		if (node.focusable === focusable) return;
		node.focusable = focusable;
		if (!focusable && isFocusedElement(this)) this.blur();
	}

	/**
	 * Whether Tab and Shift+Tab stop at the element while it can have the focus, as they do in a browser at tabindex="0"
	 * and not at tabindex="-1". True by default, except on a Dialog.
	 */
	get tabbable(): boolean {
		return this[layoutSymbol].tabbable;
	}

	set tabbable(tabbable: boolean) {
		this[layoutSymbol].tabbable = tabbable;
	}

	/**
	 * Whether a Dialog or a Popover gives the element the focus when it opens. Without one, a Dialog gives it to its
	 * first focusable element, and a Popover does not move it. In a component that TuiDomScreen gives the focus, the
	 * element gets it once the component shows, unless something in the document has it.
	 */
	get autoFocus(): boolean {
		return this[layoutSymbol].autoFocus;
	}

	set autoFocus(autoFocus: boolean) {
		this[layoutSymbol].autoFocus = autoFocus;
	}

	/**
	 * Gives the element the focus: keys and pastes go to it. Does nothing while it has the focus already, is not
	 * focusable or not shown, or is under an open modal dialog. As in a browser, every ScrollView around it scrolls to
	 * show it, or the caret of an Input or a TextArea, but here no further than it takes. A press that gives the focus,
	 * and a Dialog or Popover that gives it back, scroll nothing.
	 */
	focus(): void {
		if (giveFocus(this)) revealFocus(this);
	}

	/** Takes the focus from the element, if it has it. Nothing in the document has it then. */
	blur(): void {
		const root = rootOf(this);
		if (root[layoutSymbol].extras?.activeElement !== this) return;
		clearActiveElement(root, true);
	}

	remove(): void {
		if (this[layoutSymbol].extras?.host) throw new Error("The document root cannot be removed");
		detach(this)?.requestRender();
	}

	/**
	 * Puts the nodes right before the element, in its parent, moving those that are somewhere else; the element itself
	 * may be one of them. Does nothing on an element without a parent.
	 */
	before(this: Span, ...nodes: (Span | string)[]): void;
	before(this: BlockChild, ...nodes: BlockChild[]): void;
	before(this: Element, ...nodes: (Element | string)[]): void {
		if (siblingMutationSymbol in this) {
			(this[siblingMutationSymbol] as InlineSiblingHooks).before(nodes as (Span | string)[]);
			return;
		}
		const elements = nodes as BlockChild[];
		const parent = parentAround(this);
		if (parent) insertBeforeChild(parent, elements, childStaying(parent, parent.children.indexOf(this), elements));
	}

	/** Puts the nodes right after the element, as before() puts them before it. */
	after(this: Span, ...nodes: (Span | string)[]): void;
	after(this: BlockChild, ...nodes: BlockChild[]): void;
	after(this: Element, ...nodes: (Element | string)[]): void {
		if (siblingMutationSymbol in this) {
			(this[siblingMutationSymbol] as InlineSiblingHooks).after(nodes as (Span | string)[]);
			return;
		}
		const elements = nodes as BlockChild[];
		const parent = parentAround(this);
		if (parent) insertBeforeChild(parent, elements, childStaying(parent, parent.children.indexOf(this) + 1, elements));
	}

	/** Puts the nodes in the place of the element, which leaves its parent unless it is one of them. */
	replaceWith(this: Span, ...nodes: (Span | string)[]): void;
	replaceWith(this: BlockChild, ...nodes: BlockChild[]): void;
	replaceWith(this: Element, ...nodes: (Element | string)[]): void {
		if (siblingMutationSymbol in this) {
			(this[siblingMutationSymbol] as InlineSiblingHooks).replaceWith(nodes as (Span | string)[]);
			return;
		}
		const elements = nodes as BlockChild[];
		const parent = parentAround(this);
		if (!parent) return;
		for (const element of elements) assertCanContain(parent, element);
		const next = childStaying(parent, parent.children.indexOf(this) + 1, elements);
		changingTree(() => {
			if (!elements.includes(this)) detach(this)?.requestRender();
			insertBeforeChild(parent, elements, next);
		});
	}

	/** Whether `other` is this element or inside it. */
	contains(other: Element | null): boolean {
		for (let element = other; element; element = element.parentElement) if (element === this) return true;
		return false;
	}

	addEventListener<K extends keyof this[typeof eventMap]>(
		type: K,
		listener: (event: ListenedEvent<this[typeof eventMap][K], this>) => void,
		options?: ListenerOptions,
	): void {
		const extras = ensureExtras(this[layoutSymbol]);
		extras.listeners ??= [];
		addListener(extras.listeners, type as string, listener, options);
	}

	removeEventListener<K extends keyof this[typeof eventMap]>(
		type: K,
		listener: (event: ListenedEvent<this[typeof eventMap][K], this>) => void,
		options?: { readonly capture?: boolean },
	): void {
		const listeners = this[layoutSymbol].extras?.listeners;
		if (listeners) removeListener(listeners, type as string, listener, options?.capture ?? false);
	}

	/**
	 * Sends the event to the element, and to those around it as a browser does, and returns false when a listener called
	 * preventDefault() on an event that can be cancelled. It only calls the listeners: a click or a key sent this way does
	 * nothing the document does by default after one of the user's.
	 */
	dispatchEvent<K extends keyof this[typeof eventMap]>(
		event: this[typeof eventMap][K] & { readonly type: K },
	): boolean {
		return dispatchEvent(this, event as unknown as TuiEvent<unknown, unknown>);
	}

	/**
	 * Scrolls every ScrollView around the element so that the element shows, as a browser does: `block` says where it
	 * goes up and down, "start" by default, and `inline` where it goes across, "nearest" by default. "nearest" scrolls
	 * only when the element does not show yet, and only as far as it takes. An element that is not laid out yet is
	 * scrolled to after the next layout.
	 */
	scrollIntoView(
		options: { readonly block?: ScrollLogicalPosition; readonly inline?: ScrollLogicalPosition } = {},
	): void {
		const alignment = { block: options.block ?? "start", inline: options.inline ?? "nearest" };
		const root = rootOf(this);
		if (!scrollIntoViewNow(this, alignment) || scrollsAfterLayout(root)) requestScroll(root, this, alignment);
		hostOf(this)?.requestRender();
	}

	/** @internal */
	[styleChangedSymbol](key: PropertyKey): void {
		if (REPAINT_ONLY_STYLES.has(key)) {
			hostOf(this)?.requestRender();
			return;
		}
		const node = this[layoutSymbol];
		if (COUNTED_STYLES.has(key)) {
			const { parent, style } = node;
			const kinds = parent ? childKinds(this, parent) : 0;
			node.absolute = style.position === "absolute";
			node.inset =
				style.top !== undefined || style.right !== undefined || style.bottom !== undefined || style.left !== undefined;
			node.shrinks = (style.flexShrink ?? 0) > 0;
			if (parent) recount(parent, kinds, childKinds(this, parent));
		}
		node.firstDirtyChild = 0;
		invalidateLayout(this)?.requestRender();
	}

	/**
	 * The element's box in screen cells. As in a browser, a document that changed since its last layout is laid out
	 * first. It is an empty rect at the origin while the element is hidden, not laid out, or not in a document.
	 */
	getBoundingClientRect(): Rect {
		ensureFreshLayout(this);
		return this[placedRectSymbol]();
	}

	/** @internal The element's box in screen cells as of the last layout, which is the one on the screen. */
	[placedRectSymbol](): Rect {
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
				const offset = clampedScrollOffset(parent);
				x -= offset.left;
				y -= offset.top;
			}
			element = parent;
		}
		return { x: 0, y: 0, width: 0, height: 0 };
	}

	/**
	 * The boxes the element covers, in screen cells: one, or one per row for a Span. A document that changed is laid out
	 * first, as for getBoundingClientRect(). Empty while the element is hidden, not laid out, or not in a document.
	 */
	getClientRects(): readonly Rect[] {
		ensureFreshLayout(this);
		return rendered(this) && this[layoutSymbol].rect !== EMPTY_RECT ? [this.getBoundingClientRect()] : [];
	}
}

export class Box extends Element {
	declare readonly style: BoxStyle;
	/** @internal */
	declare readonly [hooksSymbol]?: BoxHooks;

	append(...elements: BlockChild[]): void {
		for (const element of elements) assertCanContain(this, element);
		changingTree(() => {
			for (const element of elements) detach(element)?.requestRender();
			appendChildren(this, distinct(elements))?.requestRender();
		});
	}

	/** Puts the elements first among the box's children, moving them out of their current parents. */
	prepend(...elements: BlockChild[]): void {
		insertBeforeChild(this, elements, childStaying(this, 0, elements));
	}

	/** Insert `element` before `child`, or last when `child` is null, moving it out of its current parent. */
	insertBefore(element: BlockChild, child: BlockChild | null): void {
		if (child !== null && child.parentElement !== this) {
			throw new Error("The reference element is not a child of this box");
		}
		const next = child === element ? childStaying(this, this.children.indexOf(element), [element]) : child;
		insertBeforeChild(this, [element], next);
	}

	replaceChildren(...elements: BlockChild[]): void {
		for (const element of elements) assertCanContain(this, element);
		changingTree(() => {
			// As in a browser, several elements leave their places before the old children do, and a single one after them.
			if (elements.length > 1) for (const element of elements) detach(element)?.requestRender();
			const children = this[layoutSymbol].children;
			const root = rootOf(this);
			removingChildren(root, this, () => true);
			for (const child of children) {
				recount(this, childKinds(child, this), 0);
				child[layoutSymbol].parent = null;
				child[layoutSymbol].rect = EMPTY_RECT;
				leftWithObservations(child, root);
				leftDocument(child);
			}
			if (children.length > 0) ensureChildArray(this).length = 0;
			leaveTopLayerIfRemoved(root);
			this.append(...elements);
			childrenChanged(this, 0)?.requestRender();
		});
	}
}

export const scrollMetricsSymbol = Symbol("pi-tui.dom.scrollMetrics");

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

const reportedScrollSymbol = Symbol("pi-tui.dom.reportedScroll");
export const overflowProofSymbol = Symbol("pi-tui.dom.overflowProof");
export const scrollLeftSymbol = Symbol("pi-tui.dom.scrollLeft");
export const scrollTopSymbol = Symbol("pi-tui.dom.scrollTop");

/** What a view found out when it last looked whether its content is taller than it without a scroll bar. */
export interface OverflowProof {
	/** The columns the content had then. */
	readonly width: number;
	/** How many of the first children it looked at. */
	readonly children: number;
	/** The rows these take. */
	readonly rows: number;
}

/** What ScrollStyle has besides its states. */
export interface BaseScrollStyle extends BaseBoxStyle {
	/**
	 * When the view keeps the last column inside its border for the scroll bar down its side, as scrollbar-gutter does
	 * for a browser's classic scroll bars, which take one column here, or one row across. "auto", the default, keeps it
	 * while the content is taller than the view, whose content then has one column less. "stable" always keeps it, so
	 * that the content stays as wide when it gets taller than the view. Neither keeps one where overflowY is "hidden".
	 * The bar across takes the last row inside the border while the content is wider than the view.
	 *
	 * Unlike a browser, a view that has room for one column shows its content there rather than a bar with "auto".
	 */
	scrollbarGutter?: "auto" | "stable";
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
	 *
	 * With "auto", the view scrolls to the end of text whose textWrap is "nowrap", unless its textOverflow is "ellipsis",
	 * in whatever boxes the text is. Other text in a column still wraps at the width it has without such text there. A
	 * child of a row shrinks no further than such text in it, or than 10 columns of other content, unless its maxWidth is
	 * less, and its content is laid out at the width it gets.
	 *
	 * Unlike a browser:
	 * - The boxes around such text get as wide as it needs, so their borders go around it, where in a browser the text
	 *   runs out of them. An element that sets its width, or whose maxWidth is less in a row, keeps that width and cuts
	 *   the text.
	 * - The other content of a child of a row keeps 10 columns rather than its longest word.
	 */
	overflowX?: "auto" | "hidden";
	/**
	 * "auto", the default, lets the wheel scroll the view up and down, and shows a scroll bar down its side while its
	 * content is taller than the view, as overflow-y: auto does in a browser. "hidden" lets only scrollTop and
	 * scrollIntoView() scroll it that way, and shows no bar, as overflow-y: hidden does.
	 */
	overflowY?: "auto" | "hidden";
}

export interface ScrollStyle extends BaseScrollStyle, StateStyles<BaseScrollStyle> {}

/**
 * A box that shows its children through a window it scrolls, as a browser box with overflow: auto does: up and down,
 * and sideways where its overflowX is "auto". The wheel scrolls it, and its scroll bar can be dragged.
 *
 * It sends a scroll event when a layout shows its content from another place than when it last sent one, whatever moved
 * it: the wheel, its scroll bar, scrollIntoView(), setting scrollTop or scrollLeft, or content that shrank under it. As
 * in a browser, the event comes before the frame is painted, and what its listeners change is laid out again and
 * painted in that frame; a view that its listeners scroll again sends its next event in the next frame. The event does
 * not bubble, and a capture listener on an ancestor gets it. Unlike a browser, which sends it before it lays the frame
 * out, it comes once the frame is laid out, as the layout is what places a view that follows its content or shrank.
 */
export class ScrollView extends Box {
	declare readonly style: ScrollStyle;
	/** @internal */
	override readonly [hooksSymbol]: ScrollHooks = {
		contentWidth: (width) => Math.max(0, width - (this[layoutSymbol].gutter ? 1 : 0)),
		afterLayout: (contentHeight, viewportHeight) => {
			this.layOutAcross();
			this.afterLayout(contentHeight, viewportHeight - scrollbarRows(this));
			reportScrollIfMoved(this);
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
	readonly [reportedScrollSymbol] = { top: 0, left: 0 };
	/** @internal */
	[overflowProofSymbol]: OverflowProof | undefined = undefined;
	private currentScrollLeft = 0;
	private currentScrollTop = 0;

	/**
	 * The columns the view is scrolled by from the left edge of its content, as Element.scrollLeft is in a browser: from
	 * 0, which shows that edge, to scrollWidth - clientWidth, which shows the right edge. Setting it scrolls the view,
	 * which moves what the view shows over its content, as setting scrollTop does. As in a browser, what is set is brought
	 * into that range by the time it is read, and reading it lays a document that changed out first, as reading any of
	 * the view's sizes does.
	 */
	get scrollLeft(): number {
		ensureFreshLayout(this);
		return this[scrollLeftSymbol];
	}

	set scrollLeft(scrollLeft: number) {
		if (scrollLeft === this.currentScrollLeft) return;
		this.currentScrollLeft = scrollLeft;
		invalidateLayout(this)?.requestRender();
	}

	get scrollTop(): number {
		ensureFreshLayout(this);
		return this[scrollTopSymbol];
	}

	/** Scrolling moves what the view shows over its content, which stays where it was laid out. */
	set scrollTop(scrollTop: number) {
		if (scrollTop === this.currentScrollTop) return;
		this.currentScrollTop = scrollTop;
		invalidateLayout(this)?.requestRender();
	}

	/** @internal scrollLeft as it is now, set or left by the last layout. */
	get [scrollLeftSymbol](): number {
		return this.currentScrollLeft;
	}

	/** @internal scrollTop as it is now, set or left by the last layout. */
	get [scrollTopSymbol](): number {
		return this.currentScrollTop;
	}

	/**
	 * The columns of its content, padding included, as Element.scrollWidth is in a browser: as far right as its children
	 * in flow reach, and at least clientWidth.
	 */
	get scrollWidth(): number {
		ensureFreshLayout(this);
		if (this[layoutSymbol].rect === EMPTY_RECT || !rendered(this)) return 0;
		return Math.max(this.clientWidth, this[scrollMetricsSymbol].contentWidth - this.borderColumns());
	}

	/** The rows of its content, padding included, and at least clientHeight, as Element.scrollHeight is in a browser. */
	get scrollHeight(): number {
		ensureFreshLayout(this);
		if (this[layoutSymbol].rect === EMPTY_RECT || !rendered(this)) return 0;
		return Math.max(this.clientHeight, this[scrollMetricsSymbol].contentHeight - this.borderRows());
	}

	/**
	 * The columns it shows its content in, inside its border and without the column it keeps for a scroll bar, as
	 * Element.clientWidth is in a browser.
	 */
	get clientWidth(): number {
		ensureFreshLayout(this);
		if (this[layoutSymbol].rect === EMPTY_RECT || !rendered(this)) return 0;
		return Math.max(0, this[scrollMetricsSymbol].viewportWidth - this.borderColumns());
	}

	/** The rows it shows its content in, inside its border and above the row it keeps for a scroll bar. */
	get clientHeight(): number {
		ensureFreshLayout(this);
		if (this[layoutSymbol].rect === EMPTY_RECT || !rendered(this)) return 0;
		return Math.max(0, this[scrollMetricsSymbol].viewportHeight - this.borderRows());
	}

	private borderColumns(): number {
		const borders = bordersOf(this[layoutSymbol].style);
		return borders.left + borders.right;
	}

	private borderRows(): number {
		const borders = bordersOf(this[layoutSymbol].style);
		return borders.top + borders.bottom;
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
		metrics.viewportWidth = this[hooksSymbol].contentWidth(node.rect.width);
		const maxScrollLeft = metrics.contentWidth - metrics.viewportWidth;
		this.currentScrollLeft = this.currentScrollLeft > 0 ? Math.min(this.currentScrollLeft, Math.max(0, maxScrollLeft)) : 0;
	}

	protected afterLayout(contentHeight: number, viewportHeight: number): void {
		const metrics = this[scrollMetricsSymbol];
		metrics.contentHeight = contentHeight;
		metrics.viewportHeight = viewportHeight;
		const maxScrollTop = contentHeight - viewportHeight;
		this.currentScrollTop = this.currentScrollTop > 0 ? Math.min(this.currentScrollTop, Math.max(0, maxScrollTop)) : 0;
	}
}

export function clampedScrollOffset(box: Box): { readonly left: number; readonly top: number } {
	if (!(box instanceof ScrollView)) return { left: 0, top: 0 };
	const { contentWidth, contentHeight, viewportWidth, viewportHeight } = box[scrollMetricsSymbol];
	const clampAxis = (scroll: number, max: number): number => (scroll > 0 ? Math.min(scroll, Math.max(0, max)) : 0);
	const scrollTop = box[scrollTopSymbol];
	const left = clampAxis(box[scrollLeftSymbol], contentWidth - viewportWidth);
	const top =
		contentHeight === 0 && viewportHeight === 0
			? scrollTop > 0 && Number.isFinite(scrollTop)
				? scrollTop
				: 0
			: clampAxis(scrollTop, contentHeight - viewportHeight);
	return { left, top };
}

export function reportScrollIfMoved(view: ScrollView): void {
	const reported = view[reportedScrollSymbol];
	const { [scrollTopSymbol]: scrollTop, [scrollLeftSymbol]: scrollLeft } = view;
	if (scrollTop === reported.top && scrollLeft === reported.left) return;
	reported.top = scrollTop;
	reported.left = scrollLeft;
	const { extras } = rootOf(view)[layoutSymbol];
	if (extras?.host) (extras.scrolledViews ??= new Set()).add(view);
}

/**
 * The rows a view keeps across its bottom for a scroll bar, as of its last layout unless told how wide its content and
 * the view are: 1 while it draws a bar there, as its overflowX is "auto" and its content is wider than it, and else 0.
 */
export function scrollbarRows(
	view: ScrollView,
	contentWidth = view[scrollMetricsSymbol].contentWidth,
	viewportWidth = view[scrollMetricsSymbol].viewportWidth,
): number {
	const { style, extras } = view[layoutSymbol];
	return !extras?.hideScrollbar && style.overflowX === "auto" && contentWidth > viewportWidth ? 1 : 0;
}

/** Where scrollIntoView() puts an element in the view on one axis, as in a browser. */
export type ScrollLogicalPosition = "start" | "center" | "end" | "nearest";

/** Where scrollIntoView() puts an element up and down, and across. */
export interface ScrollAlignment {
	readonly block: ScrollLogicalPosition;
	readonly inline: ScrollLogicalPosition;
}

const NEAREST: ScrollAlignment = { block: "nearest", inline: "nearest" };

/** Scrolls every ScrollView around a laid-out element to show it; false when the element is not laid out. */
export function scrollIntoViewNow(element: Element, alignment: ScrollAlignment): boolean {
	return visitViewsAround(element, wholeOf(element), (view, part) => {
		scrollPartIntoView(view, part, alignment);
		return true;
	});
}

/** Scrolls to the element that has the focus, or to its caret: now, or else after the next layout that has room for it. */
export function revealFocus(element: Element): void {
	element[hooksSymbol]?.scrollToCaret?.();
	if (!scrollViewsToFocus(element) || scrollsAfterLayout(rootOf(element))) requestFocusReveal(element);
}

/** Makes the next layout scroll the views around the element that has the focus to show it, or its caret. */
export function requestFocusReveal(element: Element): void {
	requestScroll(rootOf(element), null, NEAREST);
}

/** Whether something waits for the next layout to scroll to it. What asks after it has to wait too, to go last. */
function scrollsAfterLayout(root: Element): boolean {
	return (root[layoutSymbol].extras?.scrollRequests?.size ?? 0) > 0;
}

function requestScroll(root: Element, target: Element | null, alignment: ScrollAlignment): void {
	const extras = root[layoutSymbol].extras;
	if (!extras?.host) return;
	extras.scrollRequests ??= new Map();
	extras.scrollRequests.delete(target);
	extras.scrollRequests.set(target, alignment);
}

/**
 * Scrolls every ScrollView around the element that has the focus no further than it takes to show it, or its caret.
 * Returns false when it cannot show yet: it is not laid out, or a view around it has no room for anything.
 */
export function scrollViewsToFocus(element: Element): boolean {
	const part = focusedPart(element);
	let hasRoom = true;
	const laidOut =
		part !== undefined &&
		visitViewsAround(element, part, (view, inView) => {
			const { width, height } = windowOf(view);
			if (width <= 0 || height <= 0) hasRoom = false;
			else scrollPartIntoView(view, inView, NEAREST);
			return true;
		});
	return laidOut && hasRoom;
}

/** The caret, or the element without the columns that text that does not wrap adds to it, which a view may not fit. */
function focusedPart(element: Element): Rect | undefined {
	const hooks = element[hooksSymbol];
	if (hooks?.caretCell) return hooks.caretCell();
	const whole = wholeOf(element);
	return { ...whole, width: whole.width - (element[layoutSymbol].extras?.overhang ?? 0) };
}

function wholeOf(element: Element): Rect {
	const { width, height } = element[layoutSymbol].rect;
	return { x: 0, y: 0, width, height };
}

/**
 * Calls `visit` for each ScrollView around a laid-out element, from the closest one out, until it returns false. It
 * gets where `part` of the element is in the view: from the view's top left corner, as if the view were not scrolled.
 * As in a browser, a view further out gets only what the ones inside it show of the part, or the whole part when they
 * show none of it. Returns false when the element is not laid out.
 */
function visitViewsAround(
	element: Element,
	part: Rect,
	visit: (view: ScrollView, part: Rect) => boolean,
): boolean {
	const node = element[layoutSymbol];
	if (node.rect === EMPTY_RECT || node.hidden) return false;
	let { x, y, width, height } = part;
	for (let child = element; ; ) {
		const { rect, parent, shiftX, shiftY, topLayer } = child[layoutSymbol];
		x += rect.x + shiftX;
		y += rect.y + shiftY;
		if (!parent || topLayer) return true;
		if (parent instanceof ScrollView) {
			const inView = { x, y, width, height };
			if (!visit(parent, inView)) return true;
			const shown = intersect(inView, windowOf(parent));
			if (shown.width > 0 && shown.height > 0) ({ x, y, width, height } = shown);
			x -= parent[scrollLeftSymbol];
			y -= parent[scrollTopSymbol];
		} else if (parent[layoutSymbol].rect === EMPTY_RECT) return false;
		child = parent;
	}
}

/** The part of its content that a view shows, from the view's top left corner, as if the view were not scrolled. */
function windowOf(view: ScrollView): Rect {
	const { viewportWidth, viewportHeight } = view[scrollMetricsSymbol];
	const insets = insetsOf(view[layoutSymbol].style);
	return {
		x: insets.left + view[scrollLeftSymbol],
		y: insets.top + view[scrollTopSymbol],
		width: viewportWidth - insets.left - insets.right,
		height: viewportHeight - insets.top - insets.bottom,
	};
}

function scrollPartIntoView(view: ScrollView, part: Rect, { block, inline }: ScrollAlignment): void {
	const { contentWidth, contentHeight, viewportWidth, viewportHeight } = view[scrollMetricsSymbol];
	const { left, top } = insetsOf(view[layoutSymbol].style);
	const { width, height } = windowOf(view);
	const scrollLeft = scrollTarget(inline, view[scrollLeftSymbol], part.x - left, part.width, width);
	const scrollTop = scrollTarget(block, view[scrollTopSymbol], part.y - top, part.height, height);
	view.scrollLeft = Math.max(0, Math.min(contentWidth - viewportWidth, scrollLeft));
	view.scrollTop = Math.max(0, Math.min(contentHeight - viewportHeight, scrollTop));
}

/**
 * Where to scroll a view that shows `shown` cells of its content on an axis, and is scrolled to `current`, to put an
 * item there `size` cells long, which starts `start` cells into the content.
 */
function scrollTarget(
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
