import { elementAt, type TuiDocument, topLayerRects } from "./document.ts";
import {
	bordersOf,
	canFocusElement,
	type CursorStyle,
	dispatchEvent,
	type Element,
	EMPTY_RECT,
	ensureExtras,
	hostOf,
	layoutSymbol,
	nearestTopLayerOf,
	type PointerCaptureController,
	type Rect,
	rootOf,
	ScrollView,
	scrollByRowsSymbol,
	scrollMetricsSymbol,
	scrollToSymbol,
} from "./element.ts";
import {
	type PointerButton,
	type PointerEventInit,
	TuiCancelEvent,
	TuiEvent,
	TuiPointerEvent,
	TuiWheelEvent,
} from "./events.ts";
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
import { Span, spanAtCell, TextBlock } from "./text.ts";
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
	/** The element of the top layer the hit is in, or undefined for the rest of the document. */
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
	const layers = topLayerRects(document);
	for (let index = layers.length - 1; index >= 0; index--) {
		const { element, rect, modal, ignoresPointer } = layers[index]!;
		if (ignoresPointer) continue;
		if (contains(rect, x, y)) return { element: hitWithin(element, rect, x, y), layer: element };
		if (modal) return { element, layer: element };
	}
	const { root } = document;
	const { rect } = root[layoutSymbol];
	if (rect === EMPTY_RECT || !contains(rect, x, y)) return undefined;
	return { element: hitWithin(root, rect, x, y), layer: undefined };
}

/** The deepest element at a cell inside the element placed at `rect`, or the element itself. */
function hitWithin(element: Element, rect: Rect, x: number, y: number): Element {
	const placed = elementAt(element, rect, rect, rect, x, y);
	let hit = placed?.element ?? element;
	if (hit instanceof TextBlock && placed) {
		hit = spanAtCell(hit, placed.rect, placed.clip, x, y) ?? hit;
	}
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
 * What the host draws over the rest of the document at a cell: the element that takes a pointer event there in place of
 * the elements under it, or undefined where the host draws nothing that takes the pointer.
 */
export type PointerCover = (x: number, y: number) => Element | undefined;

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
 * scroll bar of a view drags the bar, in place of what the host does with the press. As in a browser, a press with the
 * main button in a dialog that no pointerdown listener cancelled selects the dialog's text, and one on its backdrop
 * ends the selection there is; the host does both.
 *
 * As Chrome does without pointer capture, the moves and the release of a press go to the element under the pointer,
 * and a release of the main button clicks the closest element around both the pressed element and the released one,
 * unless the pressed element left the document.
 */
export class DocumentPointer implements PointerCaptureController {
	private readonly document: TuiDocument;
	private readonly cover: PointerCover | undefined;
	private position: { readonly x: number; readonly y: number } | undefined;
	private hovered: readonly Element[] = [];
	private captured: Element | undefined;
	private buttonsDown = 0;
	private abortedButton: PointerButton | undefined;
	private pressed:
		| {
				readonly target: Element;
				/** The element of the top layer the press was in, or undefined for the rest of the document. */
				readonly layer: Element | undefined;
				readonly button: PointerButton;
				/** Whether the press was on the backdrop of the dialog it hit. */
				readonly onBackdrop: boolean;
				/** Whether the press goes to the host's text selection: in a dialog it selects, on its backdrop it deselects. */
				readonly selects: boolean;
				/** Whether a listener cancelled its pointerdown, so the host leaves the press alone until its release. */
				readonly cancelled: boolean;
		  }
		| undefined;
	private dragged: { readonly view: ScrollableElement; readonly axis: ScrollAxis; readonly grabOffset: number } | undefined;
	private editing: TextControl | undefined;
	private lastPress:
		| {
				readonly target: Element;
				readonly time: number;
				readonly x: number;
				readonly y: number;
				readonly count: number;
		  }
		| undefined;
	private lastClick:
		| {
				readonly target: Element;
				readonly time: number;
				readonly x: number;
				readonly y: number;
				readonly count: number;
		  }
		| undefined;
	private cancelledClick = false;

	/** `cover` tells what the host draws over the rest of the document, which takes the pointer there first. */
	constructor(document: TuiDocument, cover?: PointerCover) {
		this.document = document;
		this.cover = cover;
		ensureExtras(document.root[layoutSymbol]).pointerCapture = this;
	}

	get capturedElement(): Element | undefined {
		return this.captured;
	}

	get hasActiveCapture(): boolean {
		return this.captured !== undefined;
	}

	/** Whether a listener cancelled the click the last event sent, so the host opens no link and clicks no component. */
	get clickCancelled(): boolean {
		return this.cancelledClick;
	}

	/** Whether a listener cancelled the pointerdown of the active press. */
	get pressCancelled(): boolean {
		return this.pressed?.cancelled === true;
	}

	setCapture(element: Element): void {
		if (this.buttonsDown === 0 || !element.isConnected || this.captured === element) return;
		while (this.captured !== undefined && this.captured !== element) {
			const previous = this.captured;
			this.captured = undefined;
			dispatchEvent(previous, new TuiEvent("lostpointercapture"), true);
			if (this.buttonsDown === 0 || !element.isConnected) {
				this.updateHover();
				return;
			}
		}
		this.captured = element;
		if (this.editing && this.editing !== element) this.editing = undefined;
		this.updateHover();
	}

	releaseCapture(element: Element): void {
		if (this.captured !== element) return;
		this.captured = undefined;
		dispatchEvent(element, new TuiEvent("lostpointercapture"), true);
		this.updateHover();
	}

	/**
	 * Cancels an active pointer capture and its press gesture without firing pointerup or click, as terminal Escape
	 * cancels an in-flight drag.
	 */
	cancelCapture(): boolean {
		const element = this.captured;
		if (!element) return false;
		this.abortedButton = this.pressed?.button ?? "left";
		this.captured = undefined;
		this.buttonsDown = 0;
		this.endGesture();
		dispatchEvent(element, new TuiEvent("lostpointercapture"), true);
		this.updateHover();
		return true;
	}

	handleRemovedFromDocument(): void {
		const element = this.captured;
		if (!element || rootOf(element) === this.document.root) return;
		this.captured = undefined;
		this.buttonsDown = 0;
		this.endGesture();
		dispatchEvent(element, new TuiEvent("lostpointercapture"), true);
		this.updateHover();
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
		if (this.abortedButton !== undefined) {
			if (input.type === "press") {
				this.abortedButton = undefined;
			} else if (input.type === "drag") {
				this.updateHover();
				return "document";
			} else if (input.type === "release") {
				if (input.button === this.abortedButton || input.button === "none") {
					this.abortedButton = undefined;
				}
				this.buttonsDown = 0;
				this.updateHover();
				return "document";
			}
		}
		// A second press of the held button means its release never came, so the press starts over.
		if (input.type === "press" && this.pressed?.button === input.button) {
			const staleCapture = this.captured;
			this.captured = undefined;
			this.endGesture();
			if (staleCapture) dispatchEvent(staleCapture, new TuiEvent("lostpointercapture"), true);
		}
		if (input.type === "press") {
			this.buttonsDown = BUTTON_BITS[input.button];
		} else if (input.type === "drag") {
			this.buttonsDown = BUTTON_BITS[input.button] || this.buttonsDown;
		} else if (input.type === "move" && !this.pressed && !this.captured) {
			this.buttonsDown = 0;
		}
		if (input.type === "wheel") {
			// As in Chrome, the wheel scrolls what is under the pointer while a button is held, and ends a scroll bar drag.
			if (this.dragged) this.endGesture();
		} else if (this.dragged || this.pressed || this.captured) {
			const route = this.continueGesture(input, this.hitAt(input.x, input.y));
			this.updateHover();
			return route;
		}
		if (input.type === "release") this.buttonsDown = 0;
		// While a press the document took selects text, the host is busy with that selection, and the wheel stays here.
		if (hostBusy && !this.pressed) {
			this.updateHover();
			return "host";
		}
		const hit = this.hitAt(input.x, input.y);
		if (input.type === "press") this.closeOutside(hit, input.x, input.y);
		if (!hit?.element.isConnected) {
			if (input.type === "press") this.buttonsDown = 0;
			this.updateHover();
			return "host";
		}
		const { element: target, layer } = hit;
		const init = this.init(input);
		let route: PointerRoute = layer ? "document" : "host";
		switch (input.type) {
			case "press": {
				const allowed = dispatchEvent(target, new TuiPointerEvent("pointerdown", init, { cancelable: true }), true);
				if (this.captured !== undefined) {
					const outside = layer !== undefined && onBackdrop(layer, input);
					if (allowed && input.button === "left" && !outside) {
						focusOnPress(this.document, target, layer);
					}
					this.pressed = {
						target: this.captured,
						layer: nearestTopLayerOf(this.captured),
						button: input.button,
						onBackdrop: false,
						selects: false,
						cancelled: true,
					};
					route = "document";
					break;
				}
				// The host draws no scroll bar of an element, so the document drags those outside the top layer too.
				if (allowed && this.startScrollbarDrag(target, input)) {
					route = "document";
					break;
				}
				const outside = layer !== undefined && onBackdrop(layer, input);
				if (allowed && input.button === "left" && !outside) {
					focusOnPress(this.document, target, layer);
					if (target instanceof TextControl) {
						hostOf(target)?.clearPageSelection?.();
						const count = this.pressCount(target, input);
						target[pointerPressSymbol](input.x, input.y, input.shift, count);
						this.editing = target;
						this.pressed = {
							target,
							layer,
							button: "left",
							onBackdrop: false,
							selects: false,
							cancelled: true,
						};
						route = "document";
						break;
					}
				}
				const selects = allowed && input.button === "left" && layer instanceof Dialog;
				this.pressed = { target, layer, button: input.button, onBackdrop: outside, selects, cancelled: !allowed };
				if (selects) route = "selection";
				else if (!allowed) route = "document";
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
		if (this.lastClick && !this.lastClick.target.isConnected) this.lastClick = undefined;
		if (this.lastPress && !this.lastPress.target.isConnected) this.lastPress = undefined;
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
		const activeButton = this.pressed?.button ?? (this.captured || this.dragged ? "left" : undefined);
		if (this.captured) {
			const captured = this.captured;
			this.captured = undefined;
			dispatchEvent(captured, new TuiEvent("lostpointercapture"), true);
		}
		this.position = undefined;
		this.buttonsDown = 0;
		this.abortedButton = activeButton ?? this.abortedButton;
		this.endGesture();
		this.updateHover();
	}

	/**
	 * Resolves the pointer cursor shape from the active capture element, or from the deepest hit element when the
	 * pointer is over document content rather than scrollbars, host covers, or a modal backdrop.
	 */
	cursorStyle(): CursorStyle {
		if (this.captured && this.captured.isConnected) {
			return resolveCursorChain(this.captured);
		}
		if (this.dragged || !this.position) return "default";
		const { x, y } = this.position;
		const hit = hitTest(this.document, x, y);
		if (!hit || !hit.element.isConnected) return "default";
		if (!hit.layer && this.cover && this.cover(x, y) !== undefined) return "default";
		if (hit.layer instanceof Dialog && !contains(hit.layer[layoutSymbol].rect, x, y)) return "default";
		if (this.hitScrollbar(hit.element, x, y)) return "default";
		return resolveCursorChain(hit.element);
	}

	/** The element at a cell: in the top layer first, then in what the host draws over the rest, then in the rest. */
	private hitAt(x: number, y: number): Hit | undefined {
		const hit = hitTest(this.document, x, y);
		if (hit?.layer || !this.cover) return hit;
		const covering = this.cover(x, y);
		return covering ? { element: covering, layer: undefined } : hit;
	}

	private continueGesture(input: PointerInput, hit: Hit | undefined): PointerRoute {
		if (this.dragged) {
			if (input.type === "release") {
				this.buttonsDown = 0;
				this.endGesture();
			} else if (input.type === "drag" || input.type === "move") {
				this.dragTo(input.x, input.y);
			}
			return "document";
		}
		const pressed = this.pressed;
		const capturedAtStart = this.captured;
		const route: PointerRoute =
			capturedAtStart !== undefined
				? "document"
				: pressed?.layer
					? pressed.selects
						? "selection"
						: "document"
					: pressed?.cancelled
						? "document"
						: "host";
		// As in a browser, pressing and releasing another button while this one is held only moves the pointer on.
		const ends =
			input.type === "release" &&
			(pressed === undefined || input.button === pressed.button || input.button === "none");
		if (ends) this.buttonsDown = 0;
		const over =
			capturedAtStart && capturedAtStart.isConnected
				? capturedAtStart
				: hit?.element.isConnected
					? hit.element
					: this.document.root;
		const init = this.init(input);
		if (!ends) {
			if (!capturedAtStart && this.editing?.isConnected && (input.type === "drag" || input.type === "move")) {
				this.editing[pointerDragSymbol](input.x, input.y);
			}
			dispatchEvent(over, new TuiPointerEvent("pointermove", init, { cancelable: true }), true);
			return this.captured !== undefined ? "document" : route;
		}
		if (!capturedAtStart && this.editing?.isConnected) this.editing[pointerReleaseSymbol]();
		dispatchEvent(over, new TuiPointerEvent("pointerup", init, { cancelable: true }), true);
		if (this.captured !== undefined) {
			const released = this.captured;
			this.captured = undefined;
			dispatchEvent(released, new TuiEvent("lostpointercapture"), true);
		}
		this.endGesture();
		if (capturedAtStart !== undefined) {
			if (pressed?.button === "left" && capturedAtStart.isConnected) {
				const detail = this.clickCount(capturedAtStart, input);
				const click = new TuiPointerEvent("click", { ...init, detail }, { cancelable: true });
				this.cancelledClick = !dispatchEvent(capturedAtStart, click, true);
			}
			return "document";
		}
		if (!pressed) return route;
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
			const detail = this.clickCount(target, input);
			const click = new TuiPointerEvent("click", { ...init, detail }, { cancelable: true });
			this.cancelledClick = !dispatchEvent(target, click, true);
		}
		return route;
	}

	private inTopLayer(element: Element): boolean {
		return this.document.root[layoutSymbol].extras?.topLayer?.includes(element) === true;
	}

	private hitScrollbar(
		target: Element,
		x: number,
		y: number,
	): { readonly view: ScrollableElement; readonly axis: ScrollAxis; readonly geometry: ScrollbarGeometry; readonly on: "thumb" | "track" } | undefined {
		if (!(target instanceof ScrollView || target instanceof TextArea) || !isScrollableElement(target)) {
			return undefined;
		}
		const rect = target.getBoundingClientRect();
		for (const axis of SCROLL_AXES) {
			const geometry = scrollbarGeometry(target, rect, axis);
			const on = geometry && onTrack(geometry, x, y);
			if (!on || (on === "track" && thumbOverContent(target, axis))) continue;
			return { view: target, axis, geometry, on };
		}
		return undefined;
	}

	private startScrollbarDrag(target: Element, input: PointerInput): boolean {
		if (input.button !== "left") return false;
		const hit = this.hitScrollbar(target, input.x, input.y);
		if (!hit) return false;
		const { view, axis, geometry, on } = hit;
		const pressed = axis === "x" ? input.x : input.y;
		const grabOffset = on === "thumb" ? pressed - geometry.thumbStart : Math.floor(geometry.thumbLength / 2);
		this.dragged = { view, axis, grabOffset };
		view[scrollMetricsSymbol].dragged = axis;
		if (on === "track") this.dragTo(input.x, input.y);
		this.document.root[layoutSymbol].extras?.host?.requestRender();
		return true;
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

	private pressCount(target: Element, input: PointerInput): number {
		const now = Date.now();
		const last = this.lastPress;
		const repeated =
			last !== undefined &&
			last.target === target &&
			now - last.time <= DOUBLE_CLICK_MS &&
			last.y === input.y &&
			Math.abs(last.x - input.x) <= 1;
		const count = repeated ? (last.count % 3) + 1 : 1;
		this.lastPress = { target, time: now, x: input.x, y: input.y, count };
		return count;
	}

	private clickCount(target: Element, input: PointerInput): number {
		const now = Date.now();
		const last = this.lastClick;
		const repeated =
			last !== undefined &&
			last.target === target &&
			now - last.time <= DOUBLE_CLICK_MS &&
			last.y === input.y &&
			Math.abs(last.x - input.x) <= 1;
		const count = repeated ? (last.count % 3) + 1 : 1;
		this.lastClick = { target, time: now, x: input.x, y: input.y, count };
		return count;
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
	 * the outermost first, as a browser does, whether the pointer moved or what is under it did. While an element holds
	 * pointer capture, the hovered chain stays locked to that element and its ancestors.
	 */
	private updateHover(): void {
		const { position } = this;
		const leaf =
			this.captured && this.captured.isConnected
				? this.captured
				: position
					? (this.hitAt(position.x, position.y)?.element ?? null)
					: null;
		const next: Element[] = [];
		for (let element: Element | null = leaf; element; element = element.parent) next.push(element);
		next.reverse();
		const previous = this.hovered;
		let common = 0;
		while (common < previous.length && common < next.length && previous[common] === next[common]) common++;
		if (common === previous.length && common === next.length) return;
		this.hovered = next;
		const init = { x: position?.x ?? -1, y: position?.y ?? -1 };
		// Unlike Chrome, where CSS :hover clears without an event on DOM removal, terminal elements clear hover styles in
		// pointerleave listeners, so detached subtrees (including VirtualList offscreen items) receive pointerleave too.
		for (let index = previous.length - 1; index >= common; index--) {
			dispatchEvent(previous[index]!, new TuiPointerEvent("pointerleave", init), false);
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
		} else if (element instanceof ScrollView) {
			if (scrollViewComponentOf(element)) return false;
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
	if (deltaX === 0) {
		return deltaY !== 0 && view[scrollByRowsSymbol](deltaY) !== deltaY;
	}
	const metrics = view[scrollMetricsSymbol];
	const { scrollLeft, scrollTop } = view;
	const left = view.style.overflowX === "auto" ? scrollLeft + deltaX : scrollLeft;
	const top = view.style.overflowY === "hidden" ? scrollTop : scrollTop + deltaY;
	const nextLeft = left === scrollLeft ? left : clamp(left, metrics.contentWidth - metrics.viewportWidth);
	const nextTop = top === scrollTop ? top : clamp(top, metrics.contentHeight - metrics.viewportHeight);
	if (nextLeft === scrollLeft && nextTop === scrollTop) return false;
	view[scrollToSymbol](nextLeft, nextTop);
	return true;
}

function clamp(scroll: number, max: number): number {
	return Math.max(0, Math.min(max, scroll));
}

/** Whether the pointer is outside `layer`, on its backdrop, when the layer is a dialog. */
function onBackdrop(layer: Element, input: PointerInput): boolean {
	return layer instanceof Dialog && !contains(layer[layoutSymbol].rect, input.x, input.y);
}

/** Focuses the nearest focusable ancestor on a left press. Unlike a browser, pressing non-focusable display content
 * keeps the current activeElement so terminal users can continue typing after scrolling or selecting output.
 */
function focusOnPress(document: TuiDocument, target: Element, layer: Element | undefined): void {
	const current = document.activeElement;
	const currentLayer = current ? nearestTopLayerOf(current) : undefined;
	for (let element: Element | null = target; element; element = element === layer ? null : element.parent) {
		if (!canFocusElement(element)) continue;
		if (element instanceof Dialog && currentLayer === element) return;
		element.focus();
		return;
	}
}

function resolveCursorChain(leaf: Element): CursorStyle {
	for (let element: Element | null = leaf; element; element = element.parent) {
		const explicit = element.style.cursor;
		if (explicit !== undefined) return explicit;
		if (element instanceof Span && Boolean(element.href)) return "pointer";
		if (element instanceof TextControl) return "text";
	}
	return "default";
}
