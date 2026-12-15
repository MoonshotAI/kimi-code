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

/** How an element is sized as a child of a Box, along the Box's main axis. */
export interface FlexItemStyle {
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
	/** Where children of a row sit across it. Children of a column always span its content width. */
	alignItems?: "stretch" | "start" | "center" | "end";
	paddingTop?: number;
	paddingRight?: number;
	paddingBottom?: number;
	paddingLeft?: number;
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
	parent: Box | null;
	readonly children: Element[];
	hidden: boolean;
	readonly style: BoxStyle;
	/** Replaces the flex item style with a legacy stack entry, which components may change while they render. */
	sizing?: StackSizing;
	rect: Rect;
	clip: Rect;
	host?: DocumentHost;
}

export interface LayoutHooks {
	beforeLayout?(rect: Rect): void;
}

export interface CanvasHooks extends LayoutHooks {
	measureWidth(width: number): number;
	measureHeight(width: number): number;
	paint(context: PaintContext): void;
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

function hostOf(element: Element): DocumentHost | undefined {
	let top = element;
	for (let parent = element.parent; parent; parent = parent.parent) top = parent;
	return top[layoutSymbol].host;
}

function requestRender(element: Element): void {
	hostOf(element)?.requestRender();
}

function notifyingStyle(element: Element, values: BoxStyle): BoxStyle {
	return new Proxy(values, {
		set(target, key, value) {
			if (!Object.is(Reflect.get(target, key), value)) {
				Reflect.set(target, key, value);
				requestRender(element);
			}
			return true;
		},
		deleteProperty(target, key) {
			if (Object.hasOwn(target, key)) {
				Reflect.deleteProperty(target, key);
				requestRender(element);
			}
			return true;
		},
	});
}

function detach(element: Element): void {
	const parent = element.parent;
	if (!parent) return;
	const siblings = parent[layoutSymbol].children;
	siblings.splice(siblings.indexOf(element), 1);
	element[layoutSymbol].parent = null;
	requestRender(parent);
}

function assertCanContain(box: Box, element: Element): void {
	if (element[layoutSymbol].host) throw new Error("The document root cannot be moved");
	for (let ancestor: Box | null = box; ancestor; ancestor = ancestor.parent) {
		if (ancestor === element) throw new Error("An element cannot be inserted into itself or its descendants");
	}
}

export abstract class Element {
	readonly [layoutSymbol]: LayoutNode = {
		parent: null,
		children: [],
		hidden: false,
		style: {},
		rect: EMPTY_RECT,
		clip: EMPTY_RECT,
	};
	readonly style: FlexItemStyle = notifyingStyle(this, this[layoutSymbol].style);

	get parent(): Box | null {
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
		if (this[layoutSymbol].hidden === hidden) return;
		this[layoutSymbol].hidden = hidden;
		requestRender(this);
	}

	remove(): void {
		if (this[layoutSymbol].host) throw new Error("The document root cannot be removed");
		detach(this);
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
		detach(element);
		children.splice(before === null ? children.length : children.indexOf(before), 0, element);
		element[layoutSymbol].parent = this;
		requestRender(this);
	}

	replaceChildren(...elements: Element[]): void {
		for (const element of elements) assertCanContain(this, element);
		const children = this[layoutSymbol].children;
		for (const child of children) child[layoutSymbol].parent = null;
		children.length = 0;
		this.append(...elements);
		requestRender(this);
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

	set scrollTop(scrollTop: number) {
		if (scrollTop === this.currentScrollTop) return;
		this.currentScrollTop = scrollTop;
		requestRender(this);
	}

	protected contentWidth(width: number): number {
		return width;
	}

	protected afterLayout(contentHeight: number, viewportHeight: number): void {
		this.currentScrollTop = Math.max(0, Math.min(this.currentScrollTop, contentHeight - viewportHeight));
	}
}

export abstract class CellCanvas extends Element {
	readonly [hooksSymbol]: CanvasHooks = {
		measureWidth: (width) => this.measureWidth(width),
		measureHeight: (width) => this.measureHeight(width),
		paint: (context) => this.paint(context),
		beforeLayout: (rect) => this.beforeLayout(rect),
	};

	protected abstract measureWidth(width: number): number;
	protected abstract measureHeight(width: number): number;
	protected abstract paint(context: PaintContext): void;
	protected beforeLayout(_rect: Rect): void {}
}
