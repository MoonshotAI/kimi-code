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

export const EMPTY_RECT: Rect = { x: 0, y: 0, width: 0, height: 0 };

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
	userSelect?: UserSelect;
}

/** Whether text can be selected; an element without a value takes the closest one set around it, as in CSS. */
export type UserSelect = "text" | "none";

/** How text looks. A span takes what its TextBlock and outer spans set, and overrides what it sets itself. */
export interface CharStyle extends TextAttributes {
	color?: Color;
	backgroundColor?: Color;
}

export interface TextBlockStyle extends FlexItemStyle, CharStyle {
	userSelect?: UserSelect;
}

export interface SpanStyle extends CharStyle {
	userSelect?: UserSelect;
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

export interface LayoutNode {
	parent: Element | null;
	readonly children: Element[];
	hidden: boolean;
	readonly style: BoxStyle & TextBlockStyle;
	inline: boolean;
	/** Replaces the flex item style with a legacy stack entry, which components may change while they render. */
	sizing?: StackSizing;
	/** Relative to the parent's top left corner, as if the parent did not scroll; EMPTY_RECT while not laid out. */
	rect: Rect;
	host?: DocumentHost;
	/** Laid out and measured again on every frame, because nothing reports when its layout changes. */
	volatile: boolean;
	/**
	 * A leaf that cannot report when its measurements change: an AnsiComponentElement that a bridge did not project, or
	 * a CellCanvas without reportsLayoutChanges. Each layout that may follow a change measures it again where its
	 * measurements are cached, and lays it out again, with its ancestors, when one of them changed.
	 */
	polled: boolean;
	/** Whether a descendant may be polled; set when one is inserted, and cleared by the layout that finds none. */
	containsPolled: boolean;
	/** The element or a descendant changed since the element was last laid out. */
	dirty: boolean;
	/** Children before this index kept their layout since the element was last laid out. */
	firstDirtyChild: number;
	/** Inner width at which the children were last placed at their natural heights in a column, or -1. */
	flowWidth: number;
	naturalHeightAt: number;
	naturalHeight: number;
	/**
	 * The layout pass that measured the cached natural height from a volatile element, and the only pass it holds
	 * in; 0 when it read none and holds until something inside changes.
	 */
	naturalHeightPass: number;
	intrinsicWidthAt: number;
	intrinsicWidth: number;
	intrinsicWidthPass: number;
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
	root[layoutSymbol].host = host;
	return root;
}

export function hostOf(element: Element): DocumentHost | undefined {
	let top = element;
	for (let parent = element.parent; parent; parent = parent.parent) top = parent;
	return top[layoutSymbol].host;
}

/** Marks the element and its ancestors to be laid out again, and returns the host of their document, if any. */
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
	return node.host;
}

function markDirty(node: LayoutNode): void {
	node.dirty = true;
	node.naturalHeightAt = Number.NaN;
	node.intrinsicWidthAt = Number.NaN;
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
	const siblings = parent[layoutSymbol].children;
	const index = siblings.lastIndexOf(element);
	siblings.splice(index, 1);
	node.parent = null;
	node.rect = EMPTY_RECT;
	return childrenChanged(parent, index);
}

/** Puts an element without a parent at `index` among the box's children, and returns the host of its document. */
export function insertChild(box: Box, element: Element, index: number): DocumentHost | undefined {
	box[layoutSymbol].children.splice(index, 0, element);
	element[layoutSymbol].parent = box;
	markContainsPolled(box, element);
	return childrenChanged(box, index);
}

/** Records on the box and its ancestors that a polled leaf may be inside them, when `child` is or holds one. */
export function markContainsPolled(box: Box, child: Element): void {
	const { polled, containsPolled } = child[layoutSymbol];
	if (!polled && !containsPolled) return;
	for (let node: Element | null = box; node && !node[layoutSymbol].containsPolled; node = node.parent) {
		node[layoutSymbol].containsPolled = true;
	}
}

function assertCanContain(box: Box, element: Element): void {
	if (element[layoutSymbol].host) throw new Error("The document root cannot be moved");
	if (element[layoutSymbol].inline) throw new Error("A Span can only be put in a TextBlock or a Span");
	for (let ancestor: Element | null = box; ancestor; ancestor = ancestor.parent) {
		if (ancestor === element) throw new Error("An element cannot be inserted into itself or its descendants");
	}
}

export abstract class Element {
	declare readonly [hooksSymbol]?: LayoutHooks;
	readonly [layoutSymbol]: LayoutNode = {
		parent: null,
		children: [],
		hidden: false,
		style: {},
		inline: false,
		rect: EMPTY_RECT,
		volatile: false,
		polled: false,
		containsPolled: false,
		dirty: true,
		firstDirtyChild: Number.POSITIVE_INFINITY,
		flowWidth: -1,
		naturalHeightAt: Number.NaN,
		naturalHeight: 0,
		naturalHeightPass: 0,
		intrinsicWidthAt: Number.NaN,
		intrinsicWidth: 0,
		intrinsicWidthPass: 0,
	};
	readonly style: FlexItemStyle & SpanStyle = notifyingStyle(this, this[layoutSymbol].style);

	get parent(): Element | null {
		return this[layoutSymbol].parent;
	}

	get children(): readonly Element[] {
		return this[layoutSymbol].children;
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
		if (this[layoutSymbol].host) throw new Error("The document root cannot be removed");
		detach(this)?.requestRender();
	}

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
			const { rect, hidden, parent, host } = element[layoutSymbol];
			if (rect === EMPTY_RECT || hidden) break;
			x += rect.x;
			y += rect.y;
			if (!parent) {
				if (host) return { x, y, width, height };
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
	declare readonly [hooksSymbol]?: BoxHooks;

	append(...elements: Element[]): void {
		for (const element of elements) this.insertBefore(element, null);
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
		children.length = 0;
		this.append(...elements);
		childrenChanged(this, 0)?.requestRender();
	}
}

export class ScrollView extends Box {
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

	override readonly [hooksSymbol]: CanvasHooks = {
		measureWidth: (width) => this.measureWidth(width),
		measureHeight: (width) => this.measureHeight(width),
		paint: (context) => this.paint(context),
		beforeLayout: (rect) => this.beforeLayout(rect),
	};

	constructor() {
		super();
		this[layoutSymbol].polled = !(new.target as typeof CellCanvas).reportsLayoutChanges;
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
