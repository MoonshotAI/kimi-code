import { elementAt, type TuiDocument, topLayerRects } from "./document.ts";
import {
	bordersOf,
	canFocusElement,
	dispatchEvent,
	type Element,
	EMPTY_RECT,
	giveFocus,
	layoutSymbol,
	nearestTopLayerOf,
	type Rect,
	ScrollView,
	scrollMetricsSymbol,
	takeSelection,
} from "./element.ts";
import { type PointerButton, type PointerEventInit, TuiCancelEvent, TuiPointerEvent, TuiWheelEvent } from "./events.ts";
import { Dialog } from "./dialog.ts";
import { scrollViewComponentOf } from "./legacy-bridge.ts";
import { Popover } from "./popover.ts";
import {
	isScrollableElement,
	type ScrollableElement,
	type ScrollAxis,
	type ScrollbarGeometry,
	scrollbarGeometry,
	scrollForThumb,
} from "./scrollbar.ts";
import {
	pointerDragSymbol,
	pointerPressSymbol,
	pointerReleaseSymbol,
	TextArea,
	TextControl,
	userScrollSymbol,
	wheelScrollSymbol,
} from "./text-control.ts";

/** A pointer event as the host reads it from the terminal, at a cell of the document. */
export interface PointerInput {
	readonly type: "press" | "release" | "move" | "drag" | "wheel";
	readonly x: number;
	readonly y: number;
	readonly button: PointerButton;
	readonly shift: boolean;
	readonly alt: boolean;
	readonly ctrl: boolean;
	/** Rows to scroll for a wheel event; negative scrolls up. */
	readonly wheelDelta?: number;
	/** Columns to scroll for a wheel event; negative scrolls left. */
	readonly wheelDeltaX?: number;
}

/**
 * Where a pointer event goes once the document saw it: to the host as well, which does what it does by default for an
 * event over the rest of the document, or for one the document took no part in; to nobody else, as the document took
 * it, or a pointerdown or wheel listener cancelled what the host would do; or to the host's text selection as well, as
 * it is part of a press with the main button in a dialog or on its backdrop: in the dialog the press selects the
 * dialog's text, and on the backdrop it ends the selection there is, as a press anywhere does.
 */
export type PointerRoute = "host" | "document" | "selection";

export interface Hit {
	readonly element: Element;
	/** The element of the top layer the hit is in, or undefined for the rest of the document and the host's layers. */
	readonly layer: Element | undefined;
}

const DOUBLE_CLICK_MS = 500;
/** The scroll bars of a view, the one painted last, which is on top where they meet, first. */
const SCROLL_AXES: readonly ScrollAxis[] = ["x", "y"];
const BUTTON_BITS: Readonly<Record<PointerButton, number>> = { left: 1, right: 2, middle: 4, none: 0 };

/**
 * The deepest element at a cell, looking in the top layer first, the element shown last first, and then in the rest of
 * the document. A cell under the thumb a thin scroll bar draws over a view's content hits the view. Outside a modal
 * dialog, the cell is on its backdrop, which is the dialog's, and nothing under it is hit. Undefined when the cell is
 * outside the document.
 */
export function hitTest(document: TuiDocument, x: number, y: number): Hit | undefined {
	return hitTopLayer(document, x, y) ?? hitPage(document, x, y);
}

/** The part of hitTest() that looks in the top layer, with what the host shows under it. */
function hitTopLayer(document: TuiDocument, x: number, y: number): Hit | undefined {
	const layers = topLayerRects(document);
	for (let index = layers.length - 1; index >= 0; index--) {
		const { element, rect, modal, host } = layers[index]!;
		if (host === "messages") continue;
		if (contains(rect, x, y)) return { element: hitWithin(element, rect, x, y), layer: host ? undefined : element };
		if (modal) return { element, layer: element };
	}
	return undefined;
}

function hitPage({ root }: TuiDocument, x: number, y: number): Hit | undefined {
	const { rect } = root[layoutSymbol];
	if (rect === EMPTY_RECT || !contains(rect, x, y)) return undefined;
	return { element: hitWithin(root, rect, x, y), layer: undefined };
}

/** The deepest element at a cell inside the element placed at `rect`, or the element itself. */
function hitWithin(element: Element, rect: Rect, x: number, y: number): Element {
	const hit = elementAt(element, rect, rect, rect, x, y)?.element ?? element;
	let over = hit;
	// A view draws its bars after all that is inside it, so the outermost thumb on the cell is on top.
	for (let at: Element | null = hit; at; at = at === element ? null : at.parent) {
		if ((at instanceof ScrollView || at instanceof TextArea) && thumbCovers(at, x, y)) over = at;
	}
	return over;
}

/**
 * Whether the view's thin bar along `axis` draws its thumb, and no track, over its last column or row, as it has no
 * border on that side.
 */
function thumbOverContent(view: ScrollableElement, axis: ScrollAxis): boolean {
	const { style } = view[layoutSymbol];
	const borders = bordersOf(style);
	return style.scrollbarWidth === "thin" && (axis === "x" ? borders.bottom : borders.right) === 0;
}

/** Whether a thumb the view draws over its content is on the cell. */
function thumbCovers(view: ScrollableElement, x: number, y: number): boolean {
	const rect = view.getBoundingClientRect();
	return SCROLL_AXES.some((axis) => {
		const geometry = thumbOverContent(view, axis) ? scrollbarGeometry(view, rect, axis) : undefined;
		return geometry !== undefined && onTrack(geometry, x, y) === "thumb";
	});
}

/** Where a cell is on a scroll bar: on its thumb, on the rest of its track, or off it. */
function onTrack(geometry: ScrollbarGeometry, x: number, y: number): "thumb" | "track" | undefined {
	const [along, across] = geometry.axis === "x" ? [x, y] : [y, x];
	if (across !== geometry.line) return undefined;
	if (along < geometry.trackStart || along >= geometry.trackStart + geometry.trackLength) return undefined;
	return along >= geometry.thumbStart && along < geometry.thumbStart + geometry.thumbLength ? "thumb" : "track";
}

function contains(rect: Rect, x: number, y: number): boolean {
	return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

/**
 * What the host draws itself over the rest of the document at a cell, under the top layer and its own layers: the
 * element that takes a pointer event there in place of the elements under it, or undefined where the host draws nothing
 * that takes the pointer.
 */
export type PointerCover = (x: number, y: number) => Element | undefined;

/** Counts the presses or clicks that follow each other on an element at one place: 1, 2, 3 and then 1 again. */
class ClickCounter {
	private last:
		| {
				readonly target: Element;
				readonly time: number;
				readonly x: number;
				readonly y: number;
				readonly count: number;
		  }
		| undefined;

	count(target: Element, input: PointerInput): number {
		const now = Date.now();
		const { last } = this;
		const repeated =
			last !== undefined &&
			last.target === target &&
			now - last.time <= DOUBLE_CLICK_MS &&
			last.y === input.y &&
			Math.abs(last.x - input.x) <= 1;
		const count = repeated ? (last.count % 3) + 1 : 1;
		this.last = { target, time: now, x: input.x, y: input.y, count };
		return count;
	}

	forget(): void {
		this.last = undefined;
	}

	/** Lets go of an element that left the document. */
	forgetRemoved(): void {
		if (this.last && !this.last.target.isConnected) this.forget();
	}
}

/**
 * The pointer of a document: it sends pointer events to elements, keeps track of the element under the pointer, and
 * does what a browser does by default in the top layer: clicks outside close popovers that ask for it, the wheel
 * scrolls, and scroll bars drag.
 *
 * Elements outside the top layer get the same events, while the host still does what it did with them before: a
 * press selects text and goes to the components under it, a click opens a link, and the wheel scrolls up and down. The
 * host does none of that for a press whose pointerdown a listener cancelled, until its release, nor for a wheel event
 * a listener cancelled, and opens no link and sends the components no click for a release whose click a listener
 * cancelled. As in the top layer, a turn of the wheel sideways scrolls the views around the element, and a press on the
 * scroll bar of a view drags the bar, in place of what the host does with the press. So does a press with the main
 * button on an element with something to activate, which a click on it then does unless a listener cancelled either. As
 * in a browser, a press with the main button in a dialog that no pointerdown listener cancelled selects the dialog's
 * text, and one on its backdrop ends the selection there is; the host does both.
 *
 * As Chrome does without pointer capture, the moves and the release of a press go to the element under the pointer,
 * and a release of the main button clicks the closest element around both the pressed element and the released one,
 * unless the pressed element left the document.
 */
export class DocumentPointer {
	private readonly document: TuiDocument;
	private readonly cover: PointerCover | undefined;
	private position: { readonly x: number; readonly y: number } | undefined;
	private hovered: readonly Element[] = [];
	private pressed:
		| {
				readonly target: Element;
				/** The element of the top layer the press was in, or undefined for the rest of the document. */
				readonly layer: Element | undefined;
				readonly button: PointerButton;
				/** Whether the press was on the backdrop of the dialog it hit. */
				readonly onBackdrop: boolean;
				/** Whether a listener cancelled its pointerdown. */
				readonly cancelled: boolean;
				/** Where the press went, and what goes on with it until its release goes too. */
				readonly route: PointerRoute;
		  }
		| undefined;
	private dragged: { readonly view: ScrollableElement; readonly axis: ScrollAxis; readonly grabOffset: number } | undefined;
	private editing: TextControl | undefined;
	private readonly presses = new ClickCounter();
	private readonly clicks = new ClickCounter();
	private cancelledClick = false;

	/** `cover` tells what the host draws over the rest of the document, which takes the pointer there first. */
	constructor(document: TuiDocument, cover?: PointerCover) {
		this.document = document;
		this.cover = cover;
	}

	/** Whether a listener cancelled the click the last event sent, so the host opens no link and clicks no component. */
	get clickCancelled(): boolean {
		return this.cancelledClick;
	}

	/** Whether a listener cancelled the pointerdown of the active press. */
	get pressCancelled(): boolean {
		return this.pressed?.cancelled === true;
	}

	/**
	 * Takes a pointer event, sends it to the elements, and returns where it goes then. The document takes one over the
	 * top layer, a press on the scroll bar of a view, one other than the wheel that goes on with a press that started
	 * in either, and a turn of the wheel sideways; one over the rest of the document goes to the host as well, unless a
	 * listener cancelled what the host would do with it. `hostBusy` tells that the host is in the middle of a gesture the
	 * document did not see start, which the document leaves alone in turn.
	 */
	handle(input: PointerInput, hostBusy: boolean): PointerRoute {
		this.position = { x: input.x, y: input.y };
		this.cancelledClick = false;
		// A second press of the held button means its release never came, so the press starts over.
		if (input.type === "press" && this.pressed?.button === input.button) this.endGesture();
		if (input.type === "wheel") {
			// As in Chrome, the wheel scrolls what is under the pointer while a button is held, and ends a scroll bar drag.
			if (this.dragged) this.endGesture();
		} else if (this.dragged || this.pressed) {
			const route = this.continueGesture(input, this.hitAt(input.x, input.y));
			this.updateHover();
			return route;
		}
		// While a press the document took selects text, the host is busy with that selection, and the wheel stays here.
		if (hostBusy && !this.pressed) {
			this.updateHover();
			return "host";
		}
		// As in a browser, the pointer enters what it presses first, also when no move told that it is there.
		if (input.type === "press") this.updateHover();
		const hit = this.hitAt(input.x, input.y);
		if (input.type === "press") this.closeOutside(hit, input.x, input.y);
		if (!hit?.element.isConnected) {
			this.updateHover();
			return "host";
		}
		const { element: target, layer } = hit;
		const init = this.init(input);
		let route: PointerRoute = layer ? "document" : "host";
		switch (input.type) {
			case "press": {
				const allowed = dispatchEvent(target, new TuiPointerEvent("pointerdown", init, { cancelable: true }), true);
				// The host draws no scroll bar of an element, so the document drags those outside the top layer too.
				if (allowed && this.startScrollbarDrag(target, input)) {
					route = "document";
					break;
				}
				const outside = layer !== undefined && onBackdrop(layer, input);
				if (allowed && input.button === "left" && !outside) {
					focusOnPress(this.document, target, layer);
					if (target instanceof TextControl) {
						takeSelection(this.document.root, target);
						const count = this.presses.count(target, input);
						target[pointerPressSymbol](input.x, input.y, input.shift, count);
						this.editing = target;
						this.pressed = {
							target,
							layer,
							button: "left",
							onBackdrop: false,
							cancelled: false,
							route: "document",
						};
						route = "document";
						break;
					}
				}
				if (!allowed) route = "document";
				else if (input.button === "left") {
					if (layer instanceof Dialog) route = "selection";
					else if (target[layoutSymbol].extras?.activate) route = "document";
				}
				this.pressed = { target, layer, button: input.button, onBackdrop: outside, cancelled: !allowed, route };
				break;
			}
			case "release":
				dispatchEvent(target, new TuiPointerEvent("pointerup", init, { cancelable: true }), true);
				break;
			case "move":
			case "drag":
				dispatchEvent(target, new TuiPointerEvent("pointermove", init, { cancelable: true }), true);
				break;
			case "wheel": {
				const deltaX = input.wheelDeltaX ?? 0;
				const deltaY = input.wheelDelta ?? 0;
				const wheel = new TuiWheelEvent({ ...init, deltaX, deltaY });
				if (!dispatchEvent(target, wheel, true)) route = "document";
				// The host scrolls the rest of the document up and down, by its legacy scroll views, which do not scroll
				// sideways; the views of the document do.
				else if (layer || deltaX !== 0) {
					scrollByWheel(this.document, target, layer, deltaX, deltaY);
					route = "document";
				} else if (scrollNativeVerticalInFlow(this.document, target, deltaY)) {
					route = "document";
				}
				break;
			}
		}
		this.updateHover();
		return route;
	}

	/**
	 * Checks the element under the pointer again, once a frame moved things under it, and forgets the element clicked
	 * last once it left the document, which a next click can no longer be on.
	 */
	afterFrame(): void {
		this.clicks.forgetRemoved();
		this.presses.forgetRemoved();
		this.updateHover();
	}

	/**
	 * Whether the target at a cell lies inside an ancestor ScrollView (up to its top-layer root and stopping at
	 * overscroll containment) that scrolls sideways, and still has room in `direction` when given.
	 */
	canScrollSidewaysAt(x: number, y: number, direction?: -1 | 1): boolean {
		const hit = this.hitAt(x, y);
		for (let element = hit?.element ?? null; element; element = element === hit?.layer ? null : element.parent) {
			if (element instanceof ScrollView) {
				if (element.style.overflowX === "auto" && element.scrollWidth > element.clientWidth) {
					if (
						direction === undefined ||
						(direction < 0
							? element.scrollLeft > 0
							: element.scrollLeft < element.scrollWidth - element.clientWidth)
					) {
						return true;
					}
				}
				if (
					element.style.overscrollBehavior === "contain" ||
					scrollViewComponentOf(element)?.overscroll === "contain"
				) {
					return false;
				}
			}
		}
		return false;
	}

	/** Forgets the pointer when it leaves the terminal, and ends whatever it was doing. */
	leave(): void {
		this.position = undefined;
		this.endGesture();
		this.updateHover();
	}

	/** The element at a cell: in the top layer first, then in what the host draws over the rest, then in the rest. */
	private hitAt(x: number, y: number): Hit | undefined {
		const onTop = hitTopLayer(this.document, x, y);
		if (onTop) return onTop;
		const covering = this.cover?.(x, y);
		return covering ? { element: covering, layer: undefined } : hitPage(this.document, x, y);
	}

	private continueGesture(input: PointerInput, hit: Hit | undefined): PointerRoute {
		if (this.dragged) {
			if (input.type === "release") this.endGesture();
			else if (input.type === "drag" || input.type === "move") this.dragTo(input.x, input.y);
			return "document";
		}
		const pressed = this.pressed!;
		const { route } = pressed;
		// As in a browser, pressing and releasing another button while this one is held only moves the pointer on.
		const ends = input.type === "release" && (input.button === pressed.button || input.button === "none");
		const over = hit?.element.isConnected ? hit.element : this.document.root;
		const init = this.init(input);
		if (!ends) {
			if (this.editing?.isConnected && (input.type === "drag" || input.type === "move")) {
				this.editing[pointerDragSymbol](input.x, input.y);
				// As with a selection of the page, a press after a drag starts counting clicks again.
				this.presses.forget();
			}
			dispatchEvent(over, new TuiPointerEvent("pointermove", init, { cancelable: true }), true);
			return route;
		}
		if (this.editing?.isConnected) this.editing[pointerReleaseSymbol]();
		dispatchEvent(over, new TuiPointerEvent("pointerup", init, { cancelable: true }), true);
		this.endGesture();
		// As in a browser, a dialog that closes on a click outside it closes when the press and the release were both on
		// its backdrop, and not after a drag from inside it.
		const { layer } = pressed;
		const clickedOutside = pressed.onBackdrop && hit?.layer === layer && onBackdrop(layer!, input);
		if (clickedOutside && layer instanceof Dialog && layer.closeOnOutsideClick && this.inTopLayer(layer)) {
			if (dispatchEvent(layer, new TuiCancelEvent("outside"), false)) layer.close();
		}
		// As in a browser, only the main button clicks, and a press on an element that left the document clicks nothing.
		const target =
			pressed.button === "left" && pressed.target.isConnected ? commonAncestor(pressed.target, over) : undefined;
		if (target) {
			const detail = this.clicks.count(target, input);
			const click = new TuiPointerEvent("click", { ...init, detail }, { cancelable: true });
			this.cancelledClick = !dispatchEvent(target, click, true);
			if (!this.cancelledClick && !pressed.cancelled) target[layoutSymbol].extras?.activate?.();
		}
		return route;
	}

	private inTopLayer(element: Element): boolean {
		return this.document.root[layoutSymbol].extras?.topLayer?.includes(element) === true;
	}

	private startScrollbarDrag(target: Element, input: PointerInput): boolean {
		if (input.button !== "left" || !(target instanceof ScrollView || target instanceof TextArea) || !isScrollableElement(target)) {
			return false;
		}
		const rect = target.getBoundingClientRect();
		for (const axis of SCROLL_AXES) {
			const geometry = scrollbarGeometry(target, rect, axis);
			const on = geometry && onTrack(geometry, input.x, input.y);
			if (!on) continue;
			if (on === "track" && thumbOverContent(target, axis)) continue;
			const pressed = axis === "x" ? input.x : input.y;
			const grabOffset = on === "thumb" ? pressed - geometry.thumbStart : Math.floor(geometry.thumbLength / 2);
			this.dragged = { view: target, axis, grabOffset };
			target[scrollMetricsSymbol].dragged = axis;
			if (on === "track") this.dragTo(input.x, input.y);
			this.document.root[layoutSymbol].extras?.host?.requestRender();
			return true;
		}
		return false;
	}

	private dragTo(x: number, y: number): void {
		const { view, axis, grabOffset } = this.dragged!;
		const geometry = scrollbarGeometry(view, view.getBoundingClientRect(), axis);
		if (!geometry) return;
		if (axis === "x") view.scrollLeft = scrollForThumb(geometry, x, grabOffset);
		else if (view instanceof TextArea) view[userScrollSymbol](scrollForThumb(geometry, y, grabOffset));
		else view.scrollTop = scrollForThumb(geometry, y, grabOffset);
	}

	private endGesture(): void {
		if (this.dragged) {
			this.dragged.view[scrollMetricsSymbol].dragged = undefined;
			this.document.root[layoutSymbol].extras?.host?.requestRender();
		}
		this.dragged = undefined;
		this.editing = undefined;
		this.pressed = undefined;
	}

	/** Closes, from the top down, the popovers that close on a click outside them and their anchor. */
	private closeOutside(hit: Hit | undefined, x: number, y: number): void {
		const stack = this.document.root[layoutSymbol].extras?.topLayer;
		if (!stack) return;
		for (const element of stack.slice().reverse()) {
			if (element instanceof Dialog) return;
			if (!(element instanceof Popover) || !element.open) continue;
			if (hit?.layer === element || insideAnchor(element.anchor, x, y)) return;
			if (!element.closeOnOutsideClick) continue;
			if (dispatchEvent(element, new TuiCancelEvent("outside"), false)) element.close();
		}
	}

	private init(input: PointerInput): PointerEventInit {
		const held = input.type === "press" || input.type === "drag" ? BUTTON_BITS[input.button] : 0;
		return {
			x: input.x,
			y: input.y,
			button: input.type === "move" || input.type === "drag" ? "none" : input.button,
			buttons: held,
			shiftKey: input.shift,
			altKey: input.alt,
			ctrlKey: input.ctrl,
		};
	}

	/**
	 * Sends pointerleave to the elements the pointer left, the innermost first, and pointerenter to those it entered,
	 * the outermost first, as a browser does, whether the pointer moved or what is under it did.
	 */
	private updateHover(): void {
		const { position } = this;
		const hit = position ? this.hitAt(position.x, position.y) : undefined;
		const next: Element[] = [];
		for (let element: Element | null = hit?.element ?? null; element; element = element.parent) next.push(element);
		next.reverse();
		const previous = this.hovered;
		let common = 0;
		while (common < previous.length && common < next.length && previous[common] === next[common]) common++;
		if (common === previous.length && common === next.length) return;
		this.hovered = next;
		const init = { x: position?.x ?? -1, y: position?.y ?? -1 };
		for (let index = previous.length - 1; index >= common; index--) {
			const element = previous[index]!;
			if (element.isConnected) dispatchEvent(element, new TuiPointerEvent("pointerleave", init), false);
		}
		for (let index = common; index < next.length; index++) {
			dispatchEvent(next[index]!, new TuiPointerEvent("pointerenter", init), false);
		}
	}
}

function insideAnchor(anchor: Popover["anchor"], x: number, y: number): boolean {
	const rect = anchor?.getBoundingClientRect();
	return rect !== undefined && rect !== null && contains(rect, x, y);
}

function commonAncestor(a: Element, b: Element): Element | undefined {
	for (let element: Element | null = a; element; element = element.parent) if (element.contains(b)) return element;
	return undefined;
}

/**
 * Scrolls by a turn of the wheel over `target`, `deltaX` columns across and `deltaY` rows down, and returns whether
 * anything scrolled. As in Chrome, the turn goes to the closest view around the target that can scroll by some of it,
 * on either axis, and that view scrolls by as much as it can: the rest is lost rather than passed on. The views looked
 * at are those up to `layer`, the element of the top layer the target is in, or up to the root when it is undefined. A
 * view whose overscrollBehavior is "contain", or a legacy one whose overscroll is, keeps the turn though it cannot
 * scroll by it. A turn no view takes scrolls the document's scrolling element, unless it was one of the views or a
 * modal dialog is open.
 */
export function scrollByWheel(
	document: TuiDocument,
	target: Element,
	layer: Element | undefined,
	deltaX: number,
	deltaY: number,
): boolean {
	const page = document.scrollingElement;
	for (let element: Element | null = target; element; element = element.parent) {
		if (element instanceof TextArea) {
			if (deltaX === 0 && element[wheelScrollSymbol](deltaY)) return true;
			if (element.style.overscrollBehavior === "contain") return false;
		} else if (element instanceof ScrollView) {
			if (scrollOnce(element, deltaX, deltaY)) return true;
			if (element === page) return false;
			const contains = element.style.overscrollBehavior === "contain";
			if (contains || scrollViewComponentOf(element)?.overscroll === "contain") return false;
		}
		if (element === layer) break;
	}
	// While a modal dialog is open, the wheel scrolls nothing under it, so the faded content under the backdrop stays
	// still, even from a popover shown over the dialog.
	if (!page || topLayerRects(document).some((rect) => rect.modal)) return false;
	return scrollOnce(page, deltaX, deltaY);
}

/** Handles vertical wheel over native TextArea or non-bridged DOM ScrollViews outside the top layer. */
function scrollNativeVerticalInFlow(document: TuiDocument, target: Element, deltaY: number): boolean {
	const page = document.scrollingElement;
	for (let element: Element | null = target; element; element = element.parent) {
		if (element instanceof TextArea) {
			if (element[wheelScrollSymbol](deltaY)) return true;
			if (element.style.overscrollBehavior === "contain") return true;
		} else if (element instanceof ScrollView && !scrollViewComponentOf(element)) {
			if (scrollOnce(element, 0, deltaY)) return true;
			if (element === page || element.style.overscrollBehavior === "contain") return true;
		} else if (element === page) {
			return false;
		}
	}
	if (!page || scrollViewComponentOf(page) || topLayerRects(document).some((rect) => rect.modal)) return false;
	return scrollOnce(page, 0, deltaY);
}

/** Scrolls the view by as much of a turn of the wheel as it can, and returns whether it scrolled. */
function scrollOnce(view: ScrollView, deltaX: number, deltaY: number): boolean {
	// A legacy scroll view scrolls only up and down, by its own state, as the host's wheel scrolls it.
	const legacy = scrollViewComponentOf(view);
	if (legacy) return deltaY !== 0 && legacy.scrollBy(deltaY) !== deltaY;
	const metrics = view[scrollMetricsSymbol];
	const { scrollLeft, scrollTop } = view;
	const left = view.style.overflowX === "auto" ? scrollLeft + deltaX : scrollLeft;
	const top = view.style.overflowY === "hidden" ? scrollTop : scrollTop + deltaY;
	const nextLeft = left === scrollLeft ? left : clamp(left, metrics.contentWidth - metrics.viewportWidth);
	const nextTop = top === scrollTop ? top : clamp(top, metrics.contentHeight - metrics.viewportHeight);
	if (nextLeft === scrollLeft && nextTop === scrollTop) return false;
	view.scrollLeft = nextLeft;
	view.scrollTop = nextTop;
	return true;
}

function clamp(scroll: number, max: number): number {
	return Math.max(0, Math.min(max, scroll));
}

/** Whether the pointer is outside `layer`, on its backdrop, when the layer is a dialog. */
function onBackdrop(layer: Element, input: PointerInput): boolean {
	return layer instanceof Dialog && !contains(layer[layoutSymbol].rect, input.x, input.y);
}

/**
 * Focuses the nearest focusable ancestor on a left press, and as in a browser scrolls nothing to it. Unlike a browser,
 * pressing non-focusable display content keeps the current activeElement so terminal users can continue typing after
 * scrolling or selecting output.
 */
function focusOnPress(document: TuiDocument, target: Element, layer: Element | undefined): void {
	const current = document.activeElement;
	const currentLayer = current ? nearestTopLayerOf(current) : undefined;
	for (let element: Element | null = target; element; element = element === layer ? null : element.parent) {
		if (!canFocusElement(element)) continue;
		if (element instanceof Dialog && currentLayer === element) return;
		giveFocus(element);
		return;
	}
}
