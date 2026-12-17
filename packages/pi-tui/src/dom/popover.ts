import {
	Box,
	type BoxStyle,
	dispatchEvent,
	Element,
	hooksSymbol,
	hostOf,
	insetsOf,
	invalidateLayout,
	layoutSymbol,
	type Rect,
	rootOf,
	ScrollView,
	type TopLayerHooks,
	topLayerOf,
} from "./element.ts";
import { type ElementEventMap, type ListenerOptions, type TuiCancelEvent, TuiEvent } from "./events.ts";
import { clearLayout, intersect, intrinsicWidth, naturalHeight } from "./layout.ts";

/** Something a popover can be placed against that is not an element, such as a range of text or a point. */
export interface VirtualAnchor {
	/** Its box in screen cells, read on every frame; null while it does not show. */
	getBoundingClientRect(): Rect | null;
}

/** The side of the anchor the popover goes on where it fits, then how it lines up along it, as in Floating UI. */
export type Placement =
	| "top"
	| "top-start"
	| "top-end"
	| "bottom"
	| "bottom-start"
	| "bottom-end"
	| "left"
	| "left-start"
	| "left-end"
	| "right"
	| "right-start"
	| "right-end";

export interface PopoverStyle extends BoxStyle {
	/**
	 * Without an anchor, how far the box is from the top edge of the screen, in cells. An axis with neither of its two
	 * sides set centers the box on it; an axis with both set and no size stretches the box between them.
	 */
	top?: number;
	right?: number;
	bottom?: number;
	left?: number;
}

export interface PopoverEventMap<TSelf = Popover> extends ElementEventMap<TSelf> {
	/** Sent when a click outside is about to close the popover; preventDefault() keeps it open. Does not bubble. */
	cancel: TuiCancelEvent<TSelf>;
	/** Sent after the popover closed, whatever closed it except leaving its document. Does not bubble. */
	close: TuiEvent<TSelf, TSelf>;
}

const INSETS = ["top", "right", "bottom", "left"] as const;

/**
 * A box shown over everything else, in the document's top layer, as a browser shows a popover: it takes no room in its
 * parent, and show() puts it above whatever is already shown there. It does not move the focus.
 *
 * With an anchor, it goes on the `placement` side of it, as close as it can, and follows it on every frame. Where it
 * does not fit, it flips to the other alignment or the opposite side as Floating UI's flip() does. Along the side it
 * takes it shifts to stay on screen, and toward the anchor it shrinks to the room between the anchor and the screen
 * edge rather than cover the anchor. When even its minimum size or its border and one row fit on neither side, it does
 * not show that frame. Without an anchor, style.top, right, bottom and left place it on the screen.
 */
export class Popover extends Box {
	declare readonly style: PopoverStyle;
	/** @internal */
	override readonly [hooksSymbol]: TopLayerHooks = {
		placeInTopLayer: (columns, rows) => this.placeInTopLayer(columns, rows),
		leaveTopLayer: () => this.leaveTopLayer(),
	};
	/** Whether a click outside the popover and its anchor closes it, after a cancel event nobody cancelled. */
	closeOnOutsideClick = false;
	private currentAnchor: Element | VirtualAnchor | null = null;
	private currentPlacement: Placement = "bottom-start";
	private matchesAnchorWidth = false;
	private shown = false;

	constructor() {
		super();
		this[layoutSymbol].topLayer = true;
	}

	get anchor(): Element | VirtualAnchor | null {
		return this.currentAnchor;
	}

	set anchor(anchor: Element | VirtualAnchor | null) {
		this.currentAnchor = anchor;
		this.relayout();
	}

	/** Defaults to "bottom-start". */
	get placement(): Placement {
		return this.currentPlacement;
	}

	set placement(placement: Placement) {
		this.currentPlacement = placement;
		this.relayout();
	}

	/** Makes the popover as wide as its anchor, unless style.width is set. */
	get matchAnchorWidth(): boolean {
		return this.matchesAnchorWidth;
	}

	set matchAnchorWidth(match: boolean) {
		this.matchesAnchorWidth = match;
		this.relayout();
	}

	get open(): boolean {
		return this.shown;
	}

	/**
	 * Shows the popover on top of the top layer. It has to be in a document, and an anchored one cannot set
	 * style.top, right, bottom or left. Showing an open popover does nothing, and does not move it to the top.
	 */
	show(): void {
		if (this.shown) return;
		const root = rootOf(this);
		if (!root[layoutSymbol].extras?.host) throw new Error("A Popover has to be in a document to be shown");
		if (this.currentAnchor !== null && INSETS.some((side) => this.style[side] !== undefined)) {
			throw new Error(
				"A Popover with an anchor goes where its placement puts it; " +
					"style.top, right, bottom and left place one without an anchor",
			);
		}
		this.shown = true;
		topLayerOf(root).push(this);
		invalidateLayout(this)?.requestRender();
	}

	/** Closes the popover and sends close. Closing a closed popover does nothing. */
	close(): void {
		if (!this.shown) return;
		const stack = topLayerOf(rootOf(this));
		stack.splice(stack.indexOf(this), 1);
		hostOf(this)?.requestRender();
		this.leaveTopLayer();
		dispatchEvent(this, new TuiEvent("close"), false);
	}

	override addEventListener<K extends keyof PopoverEventMap<this>>(
		type: K,
		listener: (event: PopoverEventMap<this>[K]) => void,
		options?: ListenerOptions,
	): void {
		super.addEventListener(type as keyof ElementEventMap<this>, listener as never, options);
	}

	override removeEventListener<K extends keyof PopoverEventMap<this>>(
		type: K,
		listener: (event: PopoverEventMap<this>[K]) => void,
		options?: { readonly capture?: boolean },
	): void {
		super.removeEventListener(type as keyof ElementEventMap<this>, listener as never, options);
	}

	private relayout(): void {
		if (this.shown) invalidateLayout(this)?.requestRender();
	}

	private leaveTopLayer(): void {
		this.shown = false;
		clearLayout(this);
	}

	private placeInTopLayer(columns: number, rows: number): Rect | undefined {
		if (columns <= 0 || rows <= 0 || !rendered(this)) return undefined;
		const anchor = this.currentAnchor === null ? undefined : anchorRect(this.currentAnchor);
		if (this.currentAnchor !== null && anchor === undefined) return undefined;
		const { style } = this;
		const stretchX = anchor === undefined && style.left !== undefined && style.right !== undefined;
		const asked =
			style.width ??
			(stretchX
				? columns - (style.left ?? 0) - (style.right ?? 0)
				: anchor && this.matchesAnchorWidth
					? anchor.width
					: intrinsicWidth(this, columns));
		const width = Math.min(columns, clamp(asked, style.minWidth, style.maxWidth));
		if (width <= 0) return undefined;
		const stretchY = anchor === undefined && style.top !== undefined && style.bottom !== undefined;
		const height = Math.min(
			rows,
			clamp(
				style.height ?? (stretchY ? rows - (style.top ?? 0) - (style.bottom ?? 0) : naturalHeight(this, width)),
				style.minHeight,
				style.maxHeight,
			),
		);
		if (height <= 0) return undefined;
		if (anchor === undefined) {
			return {
				x: inset(style.left, style.right, width, columns),
				y: inset(style.top, style.bottom, height, rows),
				width,
				height,
			};
		}
		const insets = insetsOf(style);
		const least = {
			width: Math.min(width, Math.max(style.minWidth ?? 0, insets.left + insets.right + 1)),
			height: Math.min(height, Math.max(style.minHeight ?? 0, insets.top + insets.bottom + 1)),
		};
		return placeAtAnchor(this.currentPlacement, anchor, { width, height }, least, columns, rows);
	}
}

function clamp(size: number, min: number | undefined, max: number | undefined): number {
	return Math.max(min ?? 0, Math.min(max ?? Number.MAX_SAFE_INTEGER, size));
}

/** Where a box `size` cells long starts on an axis `length` cells long, from the insets at its two ends. */
function inset(start: number | undefined, end: number | undefined, size: number, length: number): number {
	const offset =
		start !== undefined ? start : end !== undefined ? length - end - size : Math.floor((length - size) / 2);
	return Math.max(0, Math.min(length - size, offset));
}

type Side = "top" | "bottom" | "left" | "right";
type Align = "start" | "end";
interface Size {
	readonly width: number;
	readonly height: number;
}

/** How a box fits at one placement: the room toward the screen edge, and how far it runs past the screen. */
interface Fit {
	readonly side: Side;
	readonly align: Align | undefined;
	readonly room: number;
	/** Cells the box needs beyond the room between the anchor and the screen edge. */
	readonly main: number;
	/** Cells the box, lined up with the anchor, runs past the screen along the anchor, before it shifts. */
	readonly cross: number;
}

const OPPOSITE: Readonly<Record<Side, Side>> = { top: "bottom", bottom: "top", left: "right", right: "left" };

/**
 * Puts a box of `size` next to the anchor as Floating UI's flip() does: of `placement`, its other alignment and the
 * opposite side with each, it takes the earliest with room for the box beside the anchor that runs least past the
 * screen along it, else the one that runs least past the screen. There it shrinks toward the anchor to the room, but
 * not below `least`: a box that fits at that size on no side does not show, rather than lose its border or all rows.
 */
function placeAtAnchor(
	placement: Placement,
	anchor: Rect,
	size: Size,
	least: Size,
	columns: number,
	rows: number,
): Rect | undefined {
	const [side, align] = placement.split("-") as [Side, Align | undefined];
	const aligns = align ? [align, otherAlign(align)] : [undefined];
	const fits = [side, OPPOSITE[side]]
		.flatMap((trySide) => aligns.map((tryAlign) => fitAt(trySide, tryAlign, anchor, size, columns, rows)))
		.filter((fit) => fit.room >= (vertical(fit.side) ? least.height : least.width));
	const best =
		fits.filter((fit) => fit.main === 0).sort((a, b) => a.cross - b.cross)[0] ??
		fits.sort((a, b) => a.main + a.cross - (b.main + b.cross))[0];
	if (!best) return undefined;
	const { width, height } = size;
	if (vertical(best.side)) {
		const shown = Math.min(height, best.room);
		const y = best.side === "top" ? anchor.y - shown : anchor.y + anchor.height;
		return { x: alongAnchor(best.align, anchor.x, anchor.width, width, columns), y, width, height: shown };
	}
	const shown = Math.min(width, best.room);
	const x = best.side === "left" ? anchor.x - shown : anchor.x + anchor.width;
	return { x, y: alongAnchor(best.align, anchor.y, anchor.height, height, rows), width: shown, height };
}

function fitAt(side: Side, align: Align | undefined, anchor: Rect, size: Size, columns: number, rows: number): Fit {
	if (vertical(side)) {
		const room = side === "top" ? anchor.y : rows - anchor.y - anchor.height;
		const x = lineUp(align, anchor.x, anchor.width, size.width);
		const cross = Math.max(0, -x) + Math.max(0, x + size.width - columns);
		return { side, align, room, main: Math.max(0, size.height - room), cross };
	}
	const room = side === "left" ? anchor.x : columns - anchor.x - anchor.width;
	const y = lineUp(align, anchor.y, anchor.height, size.height);
	const cross = Math.max(0, -y) + Math.max(0, y + size.height - rows);
	return { side, align, room, main: Math.max(0, size.width - room), cross };
}

function vertical(side: Side): boolean {
	return side === "top" || side === "bottom";
}

function otherAlign(align: Align): Align {
	return align === "start" ? "end" : "start";
}

/** Where a box `size` cells long starts when it lines up with a side of the anchor `extent` cells long. */
function lineUp(align: Align | undefined, start: number, extent: number, size: number): number {
	return align === "start" ? start : align === "end" ? start + extent - size : start + Math.floor((extent - size) / 2);
}

/** Lines a box `size` cells long up with a side of the anchor, then shifts it to stay within `length` cells. */
function alongAnchor(align: Align | undefined, start: number, extent: number, size: number, length: number): number {
	return Math.max(0, Math.min(length - size, lineUp(align, start, extent, size)));
}

/** The anchor's box on screen, or undefined while it does not show. A Span's box covers the rows its text takes. */
function anchorRect(anchor: Element | VirtualAnchor): Rect | undefined {
	if (!(anchor instanceof Element)) return anchor.getBoundingClientRect() ?? undefined;
	if (!rendered(anchor)) return undefined;
	const rect = anchor.getBoundingClientRect();
	if (rect.width === 0 && rect.height === 0) return undefined;
	for (let parent = anchor.parent; parent; parent = parent.parent) {
		if (!(parent instanceof ScrollView)) continue;
		const visible = intersect(rect, parent.getBoundingClientRect());
		if (visible.width === 0 || visible.height === 0) return undefined;
	}
	return rect;
}

/** Whether the element and its ancestors are shown: in a document, none of them hidden or in a closed popover. */
function rendered(element: Element): boolean {
	let top = element;
	for (let current: Element | null = element; current; current = current.parent) {
		if (current.hidden || (current !== element && current instanceof Popover && !current.open)) return false;
		top = current;
	}
	return top[layoutSymbol].extras?.host !== undefined;
}
