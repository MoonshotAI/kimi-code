import type { Color, TextAttributes } from "../colors.ts";
import type { StackSizing } from "../components/stack.ts";
import type { ParsedLine } from "./ansi-line.ts";
import type { DocumentHost } from "./document.ts";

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

/** How an element is sized as a child of a Box. */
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
}

export interface BoxStyle extends FlexItemStyle {
	flexDirection?: "column" | "row";
	gap?: number;
	/** Where children of a row sit across it. Children of a column span its content width unless they set a width. */
	alignItems?: "stretch" | "start" | "center" | "end";
	paddingTop?: number;
	paddingRight?: number;
	paddingBottom?: number;
	paddingLeft?: number;
	/** "solid" draws │ down the left column of the box, which its content then starts after, as a CSS border does. */
	borderLeftStyle?: "none" | "solid";
	borderLeftColor?: Color;
	/**
	 * "contain" works as CSS user-select: contain does: a selection started in the box cannot extend outside it, and
	 * one started outside it ends at its edge instead of in it, while one that extends across it includes its content.
	 * A drag that leaves the box keeps its end on the part of the box that shows.
	 */
	userSelect?: UserSelect;
}

/**
 * Whether text can be selected, or whether a box bounds a selection. An element without a value takes the closest one
 * set around it, as in CSS, where a box set to "contain" passes on "text".
 *
 * Unlike CSS, a press or a drag end on "none" text inside selectable text goes to the nearest text, because a terminal
 * draws markers, fences and borders as text.
 */
export type UserSelect = "text" | "none" | "contain";

/** How text looks. A span takes what its TextBlock and outer spans set, and overrides what it sets itself. */
export interface CharStyle extends TextAttributes {
	color?: Color;
	backgroundColor?: Color;
}

export interface TextBlockStyle extends FlexItemStyle, CharStyle {
	userSelect?: "text" | "none";
}

export interface SpanStyle extends CharStyle {
	userSelect?: "text" | "none";
}

export interface PaintContext {
	readonly width: number;
	readonly height: number;
	readonly visible: Rect;
	writeLine(line: ParsedLine, x: number, y: number): void;
	setHardwareCursor(x: number, y: number): void;
}

export const layoutSymbol = Symbol("pi-tui.dom.layout");
export const hooksSymbol = Symbol("pi-tui.dom.hooks");

// Small integers rather than NaN or Infinity, which V8 would keep in a heap number of its own in every node.
export const NOT_MEASURED = -0x40000000;
export const NO_DIRTY_CHILD = 0x3fffffff;

export const NO_CHILDREN: readonly Element[] = Object.freeze([]);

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
	intrinsicWidthAt = NOT_MEASURED;
	intrinsicWidth = 0;
	/**
	 * Text that a copy puts before the box's text, when the selection takes that text from its start and also takes
	 * text from outside the box.
	 */
	copyPrefix: string | undefined = undefined;
}

const HIDDEN = 1;
const INLINE = 2;
const DIRTY = 4;

export class LayoutNode {
	parent: Element | null = null;
	children: readonly Element[] = NO_CHILDREN;
	readonly style: BoxStyle & CharStyle = {};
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

	/** The element or a descendant changed since the element was last laid out. */
	get dirty(): boolean {
		return (this.flags & DIRTY) !== 0;
	}

	set dirty(dirty: boolean) {
		this.flags = dirty ? this.flags | DIRTY : this.flags & ~DIRTY;
	}
}

export function ensureExtras(node: LayoutNode): LayoutExtras {
	node.extras ??= new LayoutExtras();
	return node.extras;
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
}

export function createDocumentRoot(host: DocumentHost): Box {
	const root = new Box();
	ensureExtras(root[layoutSymbol]).host = host;
	return root;
}

export function hostOf(element: Element): DocumentHost | undefined {
	let top = element;
	for (let parent = element.parent; parent; parent = parent.parent) top = parent;
	return top[layoutSymbol].extras?.host;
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
	"borderLeftColor",
	"userSelect",
]);

export const styleChangedSymbol = Symbol("pi-tui.dom.styleChanged");

const ownerSymbol = Symbol("pi-tui.dom.owner");

interface OwnedStyle extends BoxStyle {
	readonly [ownerSymbol]: Element;
}

const notifyingHandler: ProxyHandler<OwnedStyle> = {
	set(target, key, value) {
		if (!Object.is(Reflect.get(target, key), value)) {
			Reflect.set(target, key, value);
			target[ownerSymbol][styleChangedSymbol](key);
		}
		return true;
	},
	deleteProperty(target, key) {
		if (Object.hasOwn(target, key)) {
			Reflect.deleteProperty(target, key);
			target[ownerSymbol][styleChangedSymbol](key);
		}
		return true;
	},
};

function attachOwner(values: BoxStyle, element: Element): asserts values is OwnedStyle {
	Object.defineProperty(values, ownerSymbol, { value: element });
}

function notifyingStyle(element: Element, values: BoxStyle): BoxStyle {
	attachOwner(values, element);
	return new Proxy(values, notifyingHandler);
}

/** Takes the element out of its parent's children, and returns the host of the document it leaves, if any. */
export function detach(element: Element): DocumentHost | undefined {
	const node = element[layoutSymbol];
	const parent = node.parent;
	if (!parent) return undefined;
	const siblings = ensureChildArray(parent);
	const index = siblings.lastIndexOf(element);
	siblings.splice(index, 1);
	node.parent = null;
	node.rect = EMPTY_RECT;
	return childrenChanged(parent, index);
}

/** Puts an element without a parent at `index` among the box's children, and returns the host of its document. */
export function insertChild(box: Box, element: Element, index: number): DocumentHost | undefined {
	const node = box[layoutSymbol];
	if (node.children === NO_CHILDREN) node.children = [element];
	else ensureChildArray(box).splice(index, 0, element);
	element[layoutSymbol].parent = box;
	markContainsPolled(box, element);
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
	readonly style: FlexItemStyle & CharStyle & Pick<BoxStyle, "userSelect"> = notifyingStyle(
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
		node.hidden = hidden;
		invalidateLayout(this)?.requestRender();
	}

	remove(): void {
		if (this[layoutSymbol].extras?.host) throw new Error("The document root cannot be removed");
		detach(this)?.requestRender();
	}

	/** @internal */
	[styleChangedSymbol](key: PropertyKey): void {
		if (REPAINT_ONLY_STYLES.has(key)) {
			hostOf(this)?.requestRender();
			return;
		}
		this[layoutSymbol].firstDirtyChild = 0;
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
			const { rect, hidden, parent, extras } = element[layoutSymbol];
			if (rect === EMPTY_RECT || hidden) break;
			x += rect.x;
			y += rect.y;
			if (!parent) {
				if (extras?.host) return { x, y, width, height };
				break;
			}
			if (parent instanceof ScrollView) y -= parent.scrollTop;
			element = parent;
		}
		return { x: 0, y: 0, width: 0, height: 0 };
	}
}

export class Box extends Element {
	declare readonly style: BoxStyle;
	/** @internal */
	declare readonly [hooksSymbol]?: BoxHooks;

	append(...elements: Element[]): void {
		for (const element of elements) assertCanContain(this, element);
		for (const element of elements) detach(element)?.requestRender();
		const distinct = elements.length < 2 || new Set(elements).size === elements.length;
		const appended = distinct ? elements : elements.filter((element, index) => elements.lastIndexOf(element) === index);
		appendChildren(this, appended)?.requestRender();
	}

	/** Insert `element` before `child`, or last when `child` is null, moving it out of its current parent. */
	insertBefore(element: Element, child: Element | null): void {
		if (child !== null && child.parent !== this) throw new Error("The reference element is not a child of this box");
		assertCanContain(this, element);
		const children = this[layoutSymbol].children;
		const before = child === element ? (children[children.indexOf(element) + 1] ?? null) : child;
		detach(element)?.requestRender();
		insertChild(this, element, before === null ? children.length : children.indexOf(before))?.requestRender();
	}

	replaceChildren(...elements: Element[]): void {
		for (const element of elements) assertCanContain(this, element);
		const children = this[layoutSymbol].children;
		for (const child of children) {
			child[layoutSymbol].parent = null;
			child[layoutSymbol].rect = EMPTY_RECT;
		}
		if (children.length > 0) ensureChildArray(this).length = 0;
		this.append(...elements);
		childrenChanged(this, 0)?.requestRender();
	}
}

export class ScrollView extends Box {
	/** @internal */
	override readonly [hooksSymbol]: ScrollHooks = {
		contentWidth: (width) => this.contentWidth(width),
		afterLayout: (contentHeight, viewportHeight) => this.afterLayout(contentHeight, viewportHeight),
	};
	private currentScrollTop = 0;

	get scrollTop(): number {
		return this.currentScrollTop;
	}

	/** Scrolling moves what the view shows over its content, which stays where it was laid out. */
	set scrollTop(scrollTop: number) {
		if (scrollTop === this.currentScrollTop) return;
		this.currentScrollTop = scrollTop;
		invalidateLayout(this)?.requestRender();
	}

	protected contentWidth(width: number): number {
		return width;
	}

	protected afterLayout(contentHeight: number, viewportHeight: number): void {
		this.currentScrollTop = Math.max(0, Math.min(this.currentScrollTop, contentHeight - viewportHeight));
	}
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
