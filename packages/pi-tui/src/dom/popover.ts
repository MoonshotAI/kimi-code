import {
	Box,
	type BoxStyle,
	captureFocusSnapshot,
	dispatchEvent,
	Element,
	findInitialFocus,
	hooksSymbol,
	hostOf,
	insetsOf,
	invalidateLayout,
	layoutSymbol,
	nearestTopLayerOf,
	type Rect,
	rendered,
	restoreFocusSnapshot,
	retargetTopLayerFocus,
	rootOf,
	type SavedFocus,
	ScrollView,
	type TopLayerHooks,
	topLayerOf,
} from "./element.ts";
import { type ElementEventMap, type ListenerOptions, type TuiCancelEvent, TuiEvent } from "./events.ts";
import { clearLayout, intersect, intrinsicWidth, limitSize, naturalHeight } from "./layout.ts";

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

/**
 * Box styles, plus insets measured from the containing block: the screen, or with an anchor the area beside it that
 * the placement picks.
 */
export interface PopoverStyle extends BoxStyle {
	/** How far the box is from the top edge of its containing block, in rows. */
	top?: number;
	/** How far the box is from the right edge of its containing block, in columns. */
	right?: number;
	/** How far the box is from the bottom edge of its containing block, in rows. */
	bottom?: number;
	/** How far the box is from the left edge of its containing block, in columns. */
	left?: number;
}

export interface PopoverEventMap<TSelf = Popover> extends ElementEventMap<TSelf> {
	/** Sent when Escape or a click outside is about to close the popover; preventDefault() keeps it open. Does not bubble. */
	cancel: TuiCancelEvent<TSelf>;
	/** Sent after the popover closed, whatever closed it except leaving its document. Does not bubble. */
	close: TuiEvent<TSelf, TSelf>;
}

/**
 * A box shown over everything else, in the document's top layer, as a browser shows a popover: it takes no room in its
 * parent, and show() puts it above whatever is already shown there. It does not move the focus.
 *
 * With an anchor, it goes on the `placement` side of it, as close as it can, and follows it on every frame. Where it
 * does not fit, it flips to the other alignment or the opposite side as Floating UI's flip() does. Along the side it
 * takes it shifts to stay on screen, and toward the anchor it shrinks to the room between the anchor and the screen
 * edge rather than cover the anchor. When even its minimum size or its border and one row fit on neither side, it does
 * not show that frame.
 *
 * style.top, right, bottom and left measure from the screen, or with an anchor from the area beside it that the
 * placement picks, as CSS position-area does, and flip with the placement. On an axis with only one of the two set, the
 * box goes against it. Otherwise, with an anchor it goes next to the anchor, lined up as the placement says. Without
 * an anchor it is centered when neither is set, and when both are set it stretches between them, or goes against the
 * top or left one when it has a size.
 */
export class Popover extends Box {
	declare readonly style: PopoverStyle;
	/** @internal */
	override readonly [hooksSymbol]: TopLayerHooks = {
		placeInTopLayer: (columns, rows) => this.placeInTopLayer(columns, rows),
		leaveTopLayer: () => this.leaveTopLayer(),
		savedFocus: () => this.savedFocus,
		retargetSavedFocus: (closingLayer, fallback) => this.retargetSavedFocus(closingLayer, fallback),
	};
	/** Whether a click outside the popover and its anchor closes it, after a cancel event nobody cancelled. */
	closeOnOutsideClick = false;
	/** Whether pressing Escape dispatches cancel ("escape") and closes the popover when not prevented. */
	closeOnEscape = false;
	private currentAnchor: Element | VirtualAnchor | null = null;
	private currentPlacement: Placement = "bottom-start";
	private matchesAnchorWidth = false;
	private shown = false;
	private savedFocus: SavedFocus = { kind: "none" };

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
	 * Shows the popover on top of the top layer. It has to be in a document. Showing an open popover does nothing, and
	 * does not move it to the top.
	 */
	show(): void {
		if (this.shown) return;
		const root = rootOf(this);
		if (!root[layoutSymbol].extras?.host) throw new Error("A Popover has to be in a document to be shown");
		this.savedFocus = captureFocusSnapshot(root);
		this.shown = true;
		topLayerOf(root).push(this);
		findInitialFocus(this, true)?.focus();
		invalidateLayout(this)?.requestRender();
	}

	/** Closes the popover, restores prior focus when focus was inside it, and sends close. */
	close(): void {
		if (!this.shown) return;
		const root = rootOf(this);
		const active = root[layoutSymbol].extras?.activeElement ?? null;
		const hadFocus = active !== null && nearestTopLayerOf(active) === this;
		const saved = this.savedFocus;
		this.savedFocus = { kind: "none" };
		retargetTopLayerFocus(root, this, saved);
		const stack = topLayerOf(root);
		const index = stack.indexOf(this);
		if (index >= 0) stack.splice(index, 1);
		hostOf(this)?.requestRender();
		this.leaveTopLayer();
		if (hadFocus) restoreFocusSnapshot(root, saved);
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
		this.savedFocus = { kind: "none" };
		clearLayout(this);
	}

	private retargetSavedFocus(closingLayer: Element, fallback: SavedFocus): void {
		if (this.savedFocus.kind === "element" && nearestTopLayerOf(this.savedFocus.element) === closingLayer) {
			this.savedFocus = fallback;
		}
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
		const width = Math.min(columns, limitSize(asked, style.minWidth, style.maxWidth));
		if (width <= 0) return undefined;
		const stretchY = anchor === undefined && style.top !== undefined && style.bottom !== undefined;
		const height = Math.min(
			rows,
			limitSize(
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
		return placeAtAnchor(this.currentPlacement, anchor, { width, height }, least, style, columns, rows);
	}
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
/** The insets at the two ends of one axis: top and bottom, or left and right. */
type AxisInsets = readonly [start: number | undefined, end: number | undefined];
/** The anchor's span on one axis of the screen, and the screen's length on it. */
interface Axis {
	readonly start: number;
	readonly size: number;
	readonly length: number;
}

/** One place tried next to the anchor, with the insets flipped along with it as CSS position-try-fallbacks does. */
interface Fit {
	readonly side: Side;
	readonly outwardInsets: AxisInsets;
	/** The span the box may take between the anchor and the screen edge, inside the insets on that axis. */
	readonly from: number;
	readonly to: number;
	/** Where the box starts along the anchor, before it shifts to stay on screen. */
	readonly start: number;
	/** Cells the box needs beyond its span toward the screen edge. */
	readonly main: number;
	/** Cells the box runs past the screen along the anchor, before it shifts. */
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
	style: PopoverStyle,
	columns: number,
	rows: number,
): Rect | undefined {
	const [side, align] = placement.split("-") as [Side, Align | undefined];
	const aligns = align ? [align, otherAlign(align)] : [undefined];
	const ys: AxisInsets = [style.top, style.bottom];
	const xs: AxisInsets = [style.left, style.right];
	const fits = [side, OPPOSITE[side]]
		.flatMap((trySide) =>
			aligns.map((tryAlign) => {
				const [outward, along] = vertical(trySide) ? [ys, xs] : [xs, ys];
				return fitAt(
					trySide,
					tryAlign,
					trySide === side ? outward : flipped(outward),
					tryAlign === align ? along : flipped(along),
					anchor,
					size,
					columns,
					rows,
				);
			}),
		)
		.filter((fit) => fit.to - fit.from >= (vertical(fit.side) ? least.height : least.width));
	const best =
		fits.filter((fit) => fit.main === 0).sort((a, b) => a.cross - b.cross)[0] ??
		fits.sort((a, b) => a.main + a.cross - (b.main + b.cross))[0];
	if (!best) return undefined;
	const [outwardSize, alongSize, alongLength] = vertical(best.side)
		? [size.height, size.width, columns]
		: [size.width, size.height, rows];
	const shown = Math.min(outwardSize, best.to - best.from);
	const nextToAnchor = best.side === "top" || best.side === "left" ? best.to - shown : best.from;
	const outward = againstInset(best.from, best.to, best.outwardInsets, shown) ?? nextToAnchor;
	const along = Math.max(0, Math.min(alongLength - alongSize, best.start));
	return vertical(best.side)
		? { x: along, y: outward, width: size.width, height: shown }
		: { x: outward, y: along, width: shown, height: size.height };
}

/** Measures a box of `size` at one place, in the area CSS position-area gives that place beside the anchor. */
function fitAt(
	side: Side,
	align: Align | undefined,
	outwardInsets: AxisInsets,
	alongInsets: AxisInsets,
	anchor: Rect,
	size: Size,
	columns: number,
	rows: number,
): Fit {
	const x: Axis = { start: anchor.x, size: anchor.width, length: columns };
	const y: Axis = { start: anchor.y, size: anchor.height, length: rows };
	const [outward, along, outwardSize, alongSize] = vertical(side)
		? [y, x, size.height, size.width]
		: [x, y, size.width, size.height];
	const before = side === "top" || side === "left";
	const from = (before ? 0 : outward.start + outward.size) + (outwardInsets[0] ?? 0);
	const to = (before ? outward.start : outward.length) - (outwardInsets[1] ?? 0);
	const start = alongAnchor(align, along, alongInsets, alongSize);
	return {
		side,
		outwardInsets,
		from,
		to,
		start,
		main: Math.max(0, outwardSize - (to - from)),
		cross: Math.max(0, -start) + Math.max(0, start + alongSize - along.length),
	};
}

/**
 * Where a box `size` cells long starts along the anchor, before it shifts, as CSS places it in its position area: the
 * area runs from the anchor's start edge for "start", to its end edge for "end", and else over the whole screen with
 * the box centered on the anchor.
 */
function alongAnchor(align: Align | undefined, axis: Axis, insets: AxisInsets, size: number): number {
	const from = (align === "start" ? axis.start : 0) + (insets[0] ?? 0);
	const to = (align === "end" ? axis.start + axis.size : axis.length) - (insets[1] ?? 0);
	const lined =
		align === "start" ? from : align === "end" ? to - size : axis.start + Math.floor((axis.size - size) / 2);
	return againstInset(from, to, insets, size) ?? lined;
}

/** Where a box `size` cells long starts between `from` and `to` when only one of the two insets is set: against it. */
function againstInset(from: number, to: number, [start, end]: AxisInsets, size: number): number | undefined {
	if (start !== undefined && end === undefined) return from;
	if (end !== undefined && start === undefined) return to - size;
	return undefined;
}

function flipped([start, end]: AxisInsets): AxisInsets {
	return [end, start];
}

function vertical(side: Side): boolean {
	return side === "top" || side === "bottom";
}

function otherAlign(align: Align): Align {
	return align === "start" ? "end" : "start";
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

