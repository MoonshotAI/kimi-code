import { AnsiComponentElement } from "./ansi-component-element.ts";
import { pointerTargetAt, type TuiDocument, topLayerRects } from "./document.ts";
import {
	canFocusElement,
	clearActiveElement,
	type ConcreteCursor,
	type Cursor,
	dispatchEvent,
	type Element,
	EMPTY_RECT,
	giveFocus,
	isActive,
	isHovered,
	layoutSymbol,
	nearestTopLayerOf,
	placedRectSymbol,
	type Rect,
	rendered,
	ScrollView,
	scrollLeftSymbol,
	scrollMetricsSymbol,
	scrollTopSymbol,
	setActive,
	setHovered,
	setInputModality,
	takeSelection,
	takesPointer,
	topLayerHooksOf,
} from "./element.ts";
import { WHEEL_GESTURE_MS } from "../tui.ts";
import {
	type PointerButton,
	type PointerEventInit,
	TuiCancelEvent,
	type TuiEventInit,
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
import { blockAround, Span, spanAt, TextBlock, textCursorAt } from "./text.ts";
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
	/** Whether a wheel event goes on with a scroll of one of the host's own views, so no view of the document takes it. */
	readonly hostScrolls?: boolean;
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
	readonly layer: Element | undefined;
	readonly backdrop: boolean;
}

export interface PointerCursorContext {
	readonly draggingSelection?: boolean;
	readonly draggingScrollbar?: boolean;
	readonly onLegacyScrollbar?: (x: number, y: number) => boolean;
	readonly legacyLinkAt?: (element: Element, x: number, y: number) => boolean;
	readonly legacyTextAt?: (element: Element, x: number, y: number) => boolean;
}

const DOUBLE_CLICK_MS = 500;
/** The scroll bars of a view, the one painted last, which is on top where they meet, first. */
const SCROLL_AXES: readonly ScrollAxis[] = ["x", "y"];
const FROM_USER: TuiEventInit = { bubbles: true, cancelable: true };
const BUTTON_BITS: Readonly<Record<PointerButton, number>> = { left: 1, right: 2, middle: 4, none: 0 };

export function hitTest(document: TuiDocument, x: number, y: number): Hit | undefined {
	const layers = topLayerRects(document);
	for (let index = layers.length - 1; index >= 0; index--) {
		const { element, rect, modal } = layers[index]!;
		const hit = contains(rect, x, y) ? hitWithin(element, rect, x, y) : undefined;
		if (hit) return { element: hit, layer: element, backdrop: false };
		if (modal) return { element: takesPointer(element) ? element : document.root, layer: element, backdrop: true };
	}
	const { root } = document;
	const { rect } = root[layoutSymbol];
	if (rect === EMPTY_RECT || !contains(rect, x, y)) return undefined;
	return { element: hitWithin(root, rect, x, y) ?? root, layer: undefined, backdrop: false };
}

function hitWithin(element: Element, rect: Rect, x: number, y: number): Element | undefined {
	const placed = pointerTargetAt(element, rect, rect, rect, x, y);
	if (!placed) return undefined;
	if (!(placed.element instanceof TextBlock)) return placed.element;
	return spanAt(placed.element, x - placed.rect.x, y - placed.rect.y) ?? placed.element;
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

/** The view that the last turn of the wheel scrolled, which keeps the turns that go on with it. */
interface WheelGesture {
	readonly view: Element;
	readonly layer: Element | undefined;
	readonly x: number;
	readonly y: number;
	readonly directionX: number;
	readonly directionY: number;
	readonly time: number;
}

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
 * scroll bar of a view drags the bar, in place of what the host does with the press. As in a browser, a press with the
 * main button in a dialog that no pointerdown listener cancelled selects the dialog's text, and one on its backdrop
 * ends the selection there is; the host does both.
 *
 * As Chrome does without pointer capture, the moves and the release of a press go to the element under the pointer,
 * and a release of the main button clicks the closest element around both the pressed element and the released one,
 * unless the pressed element left the document. Unlike Chrome, a pressed span that left the document while its text
 * block stayed counts as a press on the block, so a block that shows new text during a press still clicks.
 */
export class DocumentPointer {
	private readonly document: TuiDocument;
	private readonly cover: PointerCover | undefined;
	private position: { readonly x: number; readonly y: number } | undefined;
	/** The element under the pointer and those around it, the outermost first. One that left the document is not hovered. */
	private hovered: readonly Element[] = [];
	/** The element the main button went down on and those around it. One that left the document is not active. */
	private active: readonly Element[] = [];
	private pressed:
		| {
				readonly target: Element;
				readonly block?: TextBlock;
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
	private editingDragged = false;
	private readonly presses = new ClickCounter();
	private readonly clicks = new ClickCounter();
	private cancelledClick = false;
	private wheelGesture: WheelGesture | undefined;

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
		} else {
			this.wheelGesture = undefined;
			if (this.dragged || this.pressed) {
				const route = this.continueGesture(input, this.hitAt(input.x, input.y));
				this.updateHover();
				return route;
			}
		}
		// While a press the document took selects text, the host is busy with that selection, and the wheel stays here.
		if (hostBusy && !this.pressed) {
			this.updateHover();
			return "host";
		}
		const hit = this.hitAt(input.x, input.y);
		if (input.type === "press") this.closeOutside(hit, input.x, input.y);
		if (!hit?.element.isConnected) {
			this.updateHover();
			return "host";
		}
		const { element: target, layer } = hit;
		if (input.type === "press") setInputModality(this.document.root, "pointer");
		if (input.type === "press" && input.button === "left") this.activate(target);
		const init = this.init(input);
		let route: PointerRoute = layer ? "document" : "host";
		switch (input.type) {
			case "press": {
				const activeBeforePress = this.document.activeElement;
				const allowed = dispatchEvent(target, new TuiPointerEvent("pointerdown", init, FROM_USER));
				// The host draws no scroll bar of an element, so the document drags those outside the top layer too.
				if (allowed && this.startScrollbarDrag(target, input)) {
					route = "document";
					break;
				}
				if (allowed && input.button === "left") {
					if (this.document.activeElement === activeBeforePress) {
						focusOnPress(this.document, target, layer);
					}
					if (target instanceof TextControl) {
						takeSelection(this.document.root, target);
						const count = this.presses.count(target, input);
						target[pointerPressSymbol](input.x, input.y, input.shift, count);
						this.editing = target;
						this.editingDragged = false;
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
				this.pressed = {
					target,
					block: target instanceof Span ? blockAround(target) : undefined,
					layer,
					button: input.button,
					onBackdrop: hit.backdrop,
					selects,
					cancelled: !allowed,
				};
				if (selects) route = "selection";
				else if (!allowed) route = "document";
				break;
			}
			case "release":
				dispatchEvent(target, new TuiPointerEvent("pointerup", init, FROM_USER));
				break;
			case "move":
			case "drag":
				dispatchEvent(target, new TuiPointerEvent("pointermove", init, FROM_USER));
				break;
			case "wheel": {
				const deltaX = input.wheelDeltaX ?? 0;
				const deltaY = input.wheelDelta ?? 0;
				const wheel = new TuiWheelEvent({ ...init, deltaX, deltaY });
				if (!dispatchEvent(target, wheel)) {
					this.wheelGesture = undefined;
					route = "document";
				} else if (this.takeTurn(input, target, layer, deltaX, deltaY)) route = "document";
				break;
			}
		}
		this.updateHover();
		return route;
	}

	/**
	 * Scrolls by a turn of the wheel, and returns whether the document took it rather than the host. As in a browser, the
	 * view that one turn scrolled keeps the next ones while the wheel goes on that way with the pointer at rest, though
	 * another view slid under the pointer, until it is at its end.
	 */
	private takeTurn(
		input: PointerInput,
		target: Element,
		layer: Element | undefined,
		deltaX: number,
		deltaY: number,
	): boolean {
		const { x, y } = input;
		const turn = { layer, x, y, directionX: Math.sign(deltaX), directionY: Math.sign(deltaY), time: performance.now() };
		const last = this.wheelGesture;
		this.wheelGesture = undefined;
		const scrolled = (view: Element): void => {
			this.wheelGesture = { ...turn, view };
		};
		if (last && goesOn(last, turn) && rendered(last.view) && turnView(last.view, deltaX, deltaY)) {
			scrolled(last.view);
			return true;
		}
		// The host scrolls the rest of the document up and down, by its legacy scroll views, which do not scroll sideways;
		// the views of the document do.
		if (layer || deltaX !== 0) {
			scrollByWheel(this.document, target, layer, deltaX, deltaY, scrolled);
			return true;
		}
		return !input.hostScrolls && scrollNativeVerticalInFlow(this.document, target, deltaY, scrolled);
	}

	/** The pointer shape at the pointer's position, or undefined while the pointer is not over the terminal. */
	cursor(context?: PointerCursorContext): ConcreteCursor | undefined {
		if (this.position === undefined) return undefined;
		if (this.dragged !== undefined || context?.draggingScrollbar === true) return "default";
		if (this.editing !== undefined) {
			return this.editingDragged ? "text" : (nonAutoCursor(this.editing[layoutSymbol].style.cursor) ?? "text");
		}
		if (context?.draggingSelection === true) return "text";
		const { x, y } = this.position;
		const hit = this.hitAt(x, y);
		if (!hit || !hit.element.isConnected) return "default";
		if (!hit.layer && context?.onLegacyScrollbar?.(x, y)) return "default";
		for (let at: Element | null = hit.element; at; at = at === hit.layer ? null : at.parentElement) {
			if (scrollbarHitAt(at, x, y) !== undefined) return "default";
		}
		const block = hit.element instanceof Span ? blockAround(hit.element) : hit.element;
		if (block instanceof TextBlock) {
			const rect = block[placedRectSymbol]();
			const textHit = textCursorAt(block, x - rect.x, y - rect.y);
			if (textHit.onText) {
				const effective = textHit.cursor ?? inheritedCursor(block.parentElement);
				const own = nonAutoCursor(effective);
				if (own !== undefined) return own;
				if (textHit.hasLink) return "pointer";
				if (textHit.selectable) return "text";
				return "default";
			}
			return nonAutoCursor(inheritedCursor(hit.element)) ?? "default";
		}
		if (hit.element instanceof TextControl) return nonAutoCursor(hit.element[layoutSymbol].style.cursor) ?? "text";
		if (hit.element instanceof AnsiComponentElement) {
			if (context?.legacyLinkAt?.(hit.element, x, y)) return "pointer";
			const cursor = nonAutoCursor(inheritedCursor(hit.element));
			if (cursor !== undefined) return cursor;
			if (context?.legacyTextAt?.(hit.element, x, y)) return "text";
			return "default";
		}
		return nonAutoCursor(inheritedCursor(hit.element)) ?? "default";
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
		for (let element = hit?.element ?? null; element; element = element === hit?.layer ? null : element.parentElement) {
			if (element instanceof ScrollView) {
				const { style } = element[layoutSymbol];
				const { contentWidth, viewportWidth } = element[scrollMetricsSymbol];
				const room = contentWidth - viewportWidth;
				if (style.overflowX === "auto" && room > 0) {
					const scrollLeft = element[scrollLeftSymbol];
					if (direction === undefined || (direction < 0 ? scrollLeft > 0 : scrollLeft < room)) return true;
				}
				if (
					style.overscrollBehavior === "contain" ||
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
		this.wheelGesture = undefined;
		this.endGesture();
		this.updateHover();
	}

	/** The element at a cell: in the top layer first, then in what the host draws over the rest, then in the rest. */
	private hitAt(x: number, y: number): Hit | undefined {
		const hit = hitTest(this.document, x, y);
		if (hit?.layer || !this.cover) return hit;
		const covering = this.cover(x, y);
		return covering ? { element: covering, layer: undefined, backdrop: false } : hit;
	}

	private continueGesture(input: PointerInput, hit: Hit | undefined): PointerRoute {
		if (this.dragged) {
			if (input.type === "release") this.endGesture();
			else if (input.type === "drag" || input.type === "move") this.dragTo(input.x, input.y);
			return "document";
		}
		const pressed = this.pressed!;
		const route: PointerRoute = pressed.layer
			? pressed.selects
				? "selection"
				: "document"
			: pressed.cancelled
				? "document"
				: "host";
		// As in a browser, pressing and releasing another button while this one is held only moves the pointer on.
		const ends = input.type === "release" && (input.button === pressed.button || input.button === "none");
		const over = hit?.element.isConnected ? hit.element : this.document.root;
		const init = this.init(input);
		if (!ends) {
			if (this.editing?.isConnected && (input.type === "drag" || input.type === "move")) {
				this.editing[pointerDragSymbol](input.x, input.y);
				if (this.editing.selectionStart !== this.editing.selectionEnd) this.editingDragged = true;
				// As with a selection of the page, a press after a drag starts counting clicks again.
				this.presses.forget();
			}
			dispatchEvent(over, new TuiPointerEvent("pointermove", init, FROM_USER));
			return route;
		}
		if (this.editing?.isConnected) this.editing[pointerReleaseSymbol]();
		dispatchEvent(over, new TuiPointerEvent("pointerup", init, FROM_USER));
		// An element that left the document since the press is not active, even if it is back.
		const stayed = [pressed.target, pressed.block].find((element) => element?.isConnected && isActive(element));
		const pressedTarget = pressed.button === "left" ? stayed : undefined;
		this.endGesture();
		// As in a browser, a dialog that closes on a click outside it closes when the press and the release were both on
		// its backdrop, and not after a drag from inside it.
		const { layer } = pressed;
		const clickedOutside = pressed.onBackdrop && hit?.backdrop === true && hit.layer === layer;
		if (clickedOutside && layer instanceof Dialog && layer.closeOnOutsideClick && this.inTopLayer(layer)) {
			if (dispatchEvent(layer, new TuiCancelEvent("outside"))) layer.close();
		}
		const target = pressedTarget?.isConnected ? commonAncestor(pressedTarget, over) : undefined;
		if (target) {
			const detail = this.clicks.count(target, input);
			this.cancelledClick = !dispatchEvent(target, new TuiPointerEvent("click", { ...init, detail }, FROM_USER));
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
		const hit = scrollbarHitAt(target, input.x, input.y);
		if (!hit) return false;
		const { axis, geometry, part } = hit;
		const pressed = axis === "x" ? input.x : input.y;
		const grabOffset = part === "thumb" ? pressed - geometry.thumbStart : Math.floor(geometry.thumbLength / 2);
		this.dragged = { view: target, axis, grabOffset };
		target[scrollMetricsSymbol].dragged = axis;
		if (part === "track") this.dragTo(input.x, input.y);
		this.document.root[layoutSymbol].extras?.host?.requestRender();
		return true;
	}

	private dragTo(x: number, y: number): void {
		const { view, axis, grabOffset } = this.dragged!;
		const geometry = scrollbarGeometry(view, view[placedRectSymbol](), axis);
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
		this.editingDragged = false;
		this.pressed = undefined;
		this.activate(undefined);
	}

	/** Makes the element and those around it the active ones, or none, in place of those that were. */
	private activate(target: Element | undefined): void {
		for (const element of this.active) setActive(element, false);
		this.active = pathTo(target);
		for (const element of this.active) setActive(element, true);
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
			if (dispatchEvent(element, new TuiCancelEvent("outside"))) element.close();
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
		const next = pathTo(hit?.element);
		const previous = this.hovered.filter(isHovered);
		let common = 0;
		while (common < previous.length && common < next.length && previous[common] === next[common]) common++;
		this.hovered = next;
		if (common === previous.length && common === next.length) return;
		for (const element of previous.slice(common)) setHovered(element, false);
		for (const element of next.slice(common)) setHovered(element, true);
		const init = { x: position?.x ?? -1, y: position?.y ?? -1 };
		for (let index = previous.length - 1; index >= common; index--) {
			const element = previous[index]!;
			if (element.isConnected) dispatchEvent(element, new TuiPointerEvent("pointerleave", init));
		}
		for (let index = common; index < next.length; index++) {
			dispatchEvent(next[index]!, new TuiPointerEvent("pointerenter", init));
		}
	}
}

/** The element and those around it, the outermost first; nothing for no element. */
function pathTo(target: Element | undefined): Element[] {
	const path: Element[] = [];
	for (let element: Element | null = target ?? null; element; element = element.parentElement) path.push(element);
	return path.reverse();
}

function insideAnchor(anchor: Popover["anchor"], x: number, y: number): boolean {
	const rect = anchor?.getBoundingClientRect();
	return rect !== undefined && rect !== null && contains(rect, x, y);
}

function commonAncestor(a: Element, b: Element): Element | undefined {
	for (let element: Element | null = a; element; element = element.parentElement) if (element.contains(b)) return element;
	return undefined;
}

/**
 * Scrolls by a turn of the wheel over `target`, `deltaX` columns across and `deltaY` rows down, and returns whether
 * anything scrolled. As in Chrome, the turn goes to the closest view around the target that can scroll by some of it,
 * on either axis, and that view scrolls by as much as it can: the rest is lost rather than passed on. The views looked
 * at are those up to `layer`, the element of the top layer the target is in, or up to the root when it is undefined. A
 * view whose overscrollBehavior is "contain", or a legacy one whose overscroll is, keeps the turn though it cannot
 * scroll by it. A turn no view takes scrolls the document's scrolling element, unless it was one of the views or a
 * modal dialog is open. `scrolled` is called with the view that scrolled.
 */
export function scrollByWheel(
	document: TuiDocument,
	target: Element,
	layer: Element | undefined,
	deltaX: number,
	deltaY: number,
	scrolled?: (view: Element) => void,
): boolean {
	const scrolls = (view: Element): boolean => {
		if (!turnView(view, deltaX, deltaY)) return false;
		scrolled?.(view);
		return true;
	};
	const page = document.scrollingElement;
	for (let element: Element | null = target; element; element = element.parentElement) {
		if (element instanceof TextArea) {
			if (scrolls(element)) return true;
			if (keepsWheel(element)) return false;
		} else if (element instanceof ScrollView) {
			if (scrolls(element)) return true;
			if (element === page) return false;
			if (keepsWheel(element) || scrollViewComponentOf(element)?.overscroll === "contain") return false;
		}
		if (element === layer) break;
	}
	// While a modal dialog is open, the wheel scrolls nothing under it, so the faded content under the backdrop stays
	// still, even from a popover shown over the dialog.
	if (!page || topLayerRects(document).some((rect) => rect.modal)) return false;
	return scrolls(page);
}

function keepsWheel(view: Element): boolean {
	return view[layoutSymbol].style.overscrollBehavior === "contain";
}

/** Whether `turn` is part of the gesture that `last` was: the wheel goes on the same way, soon after, at the same cell. */
function goesOn(last: WheelGesture, turn: Omit<WheelGesture, "view">): boolean {
	return (
		turn.time - last.time <= WHEEL_GESTURE_MS &&
		turn.x === last.x &&
		turn.y === last.y &&
		turn.directionX === last.directionX &&
		turn.directionY === last.directionY &&
		turn.layer === last.layer
	);
}

/** Scrolls a view by as much of a turn of the wheel as it can, and returns whether it scrolled. */
function turnView(view: Element, deltaX: number, deltaY: number): boolean {
	if (view instanceof TextArea) return deltaX === 0 && view[wheelScrollSymbol](deltaY);
	return view instanceof ScrollView && scrollOnce(view, deltaX, deltaY);
}

/** Handles vertical wheel over native TextArea or non-bridged DOM ScrollViews outside the top layer. */
function scrollNativeVerticalInFlow(
	document: TuiDocument,
	target: Element,
	deltaY: number,
	scrolled: (view: Element) => void,
): boolean {
	const scrolls = (view: Element): boolean => {
		if (!turnView(view, 0, deltaY)) return false;
		scrolled(view);
		return true;
	};
	const page = document.scrollingElement;
	for (let element: Element | null = target; element; element = element.parentElement) {
		if (element instanceof TextArea) {
			if (scrolls(element)) return true;
			if (keepsWheel(element)) return true;
		} else if (element instanceof ScrollView && !scrollViewComponentOf(element)) {
			if (scrolls(element)) return true;
			if (element === page || keepsWheel(element)) return true;
		} else if (element === page) {
			return false;
		}
	}
	if (!page || scrollViewComponentOf(page) || topLayerRects(document).some((rect) => rect.modal)) return false;
	return scrolls(page);
}

/** Scrolls the view by as much of a turn of the wheel as it can, and returns whether it scrolled. */
function scrollOnce(view: ScrollView, deltaX: number, deltaY: number): boolean {
	// A legacy scroll view scrolls only up and down, by its own state, as the host's wheel scrolls it.
	const legacy = scrollViewComponentOf(view);
	if (legacy) return deltaY !== 0 && legacy.scrollBy(deltaY) !== deltaY;
	const metrics = view[scrollMetricsSymbol];
	const { style } = view[layoutSymbol];
	const { [scrollLeftSymbol]: scrollLeft, [scrollTopSymbol]: scrollTop } = view;
	const left = style.overflowX === "auto" ? scrollLeft + deltaX : scrollLeft;
	const top = style.overflowY === "hidden" ? scrollTop : scrollTop + deltaY;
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

function nonAutoCursor(cursor: Cursor | undefined): ConcreteCursor | undefined {
	return cursor !== undefined && cursor !== "auto" ? cursor : undefined;
}

function inheritedCursor(start: Element | null): Cursor | undefined {
	for (let element = start; element; element = element.parentElement) {
		const cursor = element[layoutSymbol].style.cursor;
		if (cursor !== undefined) return cursor;
		if (element instanceof Span && element.href) return "pointer";
	}
	return undefined;
}

function scrollbarHitAt(
	element: Element,
	x: number,
	y: number,
):
	| { readonly axis: ScrollAxis; readonly geometry: ScrollbarGeometry; readonly part: "thumb" | "track" }
	| undefined {
	if ((!(element instanceof ScrollView) && !(element instanceof TextArea)) || !isScrollableElement(element)) {
		return undefined;
	}
	const rect = element[placedRectSymbol]();
	for (const axis of SCROLL_AXES) {
		const geometry = scrollbarGeometry(element, rect, axis);
		if (!geometry) continue;
		const part = onTrack(geometry, x, y);
		if (part) return { axis, geometry, part };
	}
	return undefined;
}

/**
 * Gives the focus to the closest element around a press with the main button that can have it, and as in a browser
 * scrolls nothing to it. A press on anything else in the page takes the focus from the element that has it, while one
 * in a dialog or on its backdrop gives it to the dialog. What belongs to the host keeps the focus, as a browser's own
 * search field does.
 */
function focusOnPress(document: TuiDocument, target: Element, layer: Element | undefined): void {
	for (let element: Element | null = target; element; element = element === layer ? null : element.parentElement) {
		if (!canFocusElement(element)) continue;
		giveFocus(element);
		return;
	}
	const { activeElement } = document;
	const around = activeElement && nearestTopLayerOf(activeElement);
	if (!around || !topLayerHooksOf(around).ownedByHost) clearActiveElement(document.root, true);
}
