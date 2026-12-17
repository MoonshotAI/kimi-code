import { firstVisibleChild, MANY_CHILDREN, paddingBox, type TuiDocument, topLayerRects } from "./document.ts";
import {
	Box,
	dispatchEvent,
	type Element,
	EMPTY_RECT,
	layoutSymbol,
	type Rect,
	ScrollView,
	scrollMetricsSymbol,
} from "./element.ts";
import { type PointerButton, type PointerEventInit, TuiCancelEvent, TuiPointerEvent, TuiWheelEvent } from "./events.ts";
import { contentFrame, intersect, screenRect } from "./layout.ts";
import { Dialog } from "./dialog.ts";
import { Popover } from "./popover.ts";
import { scrollbarGeometry, scrollTopForThumb } from "./scrollbar.ts";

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
}

export interface Hit {
	readonly element: Element;
	/** The element of the top layer the hit is in, or undefined for the rest of the document. */
	readonly layer: Element | undefined;
}

const DOUBLE_CLICK_MS = 500;
const BUTTON_BITS: Readonly<Record<PointerButton, number>> = { left: 1, right: 2, middle: 4, none: 0 };

/**
 * The deepest element at a cell, looking in the top layer first, the element shown last first, and then in the rest of
 * the document. Outside a modal dialog, the cell is on its backdrop, which is the dialog's, and nothing under it is
 * hit. Undefined when the cell is outside the document.
 */
export function hitTest(document: TuiDocument, x: number, y: number): Hit | undefined {
	const layers = topLayerRects(document);
	for (let index = layers.length - 1; index >= 0; index--) {
		const { element, rect, modal } = layers[index]!;
		if (contains(rect, x, y)) return { element: hitWithin(element, rect, rect, x, y), layer: element };
		if (modal) return { element, layer: element };
	}
	const { root } = document;
	const { rect } = root[layoutSymbol];
	if (rect === EMPTY_RECT || !contains(rect, x, y)) return undefined;
	return { element: hitWithin(root, rect, rect, x, y), layer: undefined };
}

function hitWithin(element: Element, rect: Rect, clip: Rect, x: number, y: number): Element {
	if (!(element instanceof Box)) return element;
	const { children, style, extras } = element[layoutSymbol];
	if (children.length === 0) return element;
	const content = contentFrame(element, rect, clip);
	if ((extras?.absoluteChildren ?? 0) > 0) {
		const padding = intersect(clip, paddingBox(element, rect));
		for (let index = children.length - 1; index >= 0; index--) {
			const node = children[index]![layoutSymbol];
			if (!node.positioned || node.rect === EMPTY_RECT) continue;
			const childRect = screenRect(content, node.rect);
			const childClip = intersect(padding, childRect);
			if (contains(childClip, x, y)) return hitWithin(children[index]!, childRect, childClip, x, y);
		}
	}
	if (!contains(content.clip, x, y)) return element;
	const column = style.flexDirection !== "row";
	let index = column && children.length >= MANY_CHILDREN ? firstVisibleChild(children, y - content.y) : 0;
	for (; index < children.length; index++) {
		const child = children[index]!;
		const node = child[layoutSymbol];
		if (node.rect === EMPTY_RECT || !node.inFlow) continue;
		const childRect = screenRect(content, node.rect);
		if (column && childRect.y > y) break;
		if (contains(childRect, x, y)) return hitWithin(child, childRect, intersect(content.clip, childRect), x, y);
	}
	return element;
}

function contains(rect: Rect, x: number, y: number): boolean {
	return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

/**
 * The pointer of a document: it sends pointer events to elements, keeps track of the element under the pointer, and
 * does what a browser does by default: clicks outside close popovers that ask for it, the wheel scrolls, and scroll
 * bars drag.
 *
 * Until the rest of the screen is made of elements, pointer events other than pointerenter and pointerleave reach
 * only elements in the top layer; the host gives the others to its legacy components.
 */
export class DocumentPointer {
	private readonly document: TuiDocument;
	private position: { readonly x: number; readonly y: number } | undefined;
	private hovered: readonly Element[] = [];
	private pressed:
		| {
				readonly target: Element;
				readonly layer: Element;
				readonly button: PointerButton;
				/** Whether the press was on the backdrop of the dialog it hit. */
				readonly onBackdrop: boolean;
		  }
		| undefined;
	private dragged: { readonly view: ScrollView; readonly grabOffset: number } | undefined;
	private lastClick:
		| {
				readonly target: Element;
				readonly time: number;
				readonly x: number;
				readonly y: number;
				readonly count: number;
		  }
		| undefined;

	constructor(document: TuiDocument) {
		this.document = document;
	}

	/**
	 * Takes a pointer event and returns whether it is the document's, which the host then leaves alone: one over the
	 * top layer, or one other than the wheel that goes on with a press that started there. `hostBusy` tells that the
	 * host is in the middle of a gesture of its own, which the document leaves alone in turn.
	 */
	handle(input: PointerInput, hostBusy: boolean): boolean {
		this.position = { x: input.x, y: input.y };
		if (input.type === "wheel") {
			// As in Chrome, the wheel scrolls what is under the pointer while a button is held, and ends a scroll bar drag.
			if (this.dragged) this.endGesture();
		} else if (this.dragged || this.pressed) {
			this.continueGesture(input);
			this.updateHover();
			return true;
		}
		if (hostBusy) {
			this.updateHover();
			return false;
		}
		const hit = hitTest(this.document, input.x, input.y);
		if (input.type === "press") this.closeOutside(hit, input.x, input.y);
		const layer = hit?.layer;
		const target = hit?.element;
		if (!layer || !target?.isConnected) {
			this.updateHover();
			return false;
		}
		const init = this.init(input);
		switch (input.type) {
			case "press": {
				const allowed = dispatchEvent(target, new TuiPointerEvent("pointerdown", init, { cancelable: true }), true);
				if (!(allowed && this.startScrollbarDrag(target, input))) {
					this.pressed = { target, layer, button: input.button, onBackdrop: onBackdrop(layer, input) };
				}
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
				const delta = input.wheelDelta ?? 0;
				const wheel = new TuiWheelEvent({ ...init, deltaY: delta });
				if (dispatchEvent(target, wheel, true)) scrollBy(this.document, target, layer, delta);
				break;
			}
		}
		this.updateHover();
		return true;
	}

	/** Checks the element under the pointer again, once a frame moved things under it. */
	afterFrame(): void {
		this.updateHover();
	}

	/** Forgets the pointer when it leaves the terminal, and ends whatever it was doing. */
	leave(): void {
		this.position = undefined;
		this.endGesture();
		this.updateHover();
	}

	private continueGesture(input: PointerInput): void {
		if (this.dragged) {
			if (input.type === "release") this.endGesture();
			else if (input.type === "drag" || input.type === "move") this.dragTo(input.y);
			return;
		}
		const pressed = this.pressed!;
		if (!pressed.target.isConnected || !this.inTopLayer(pressed.layer)) {
			if (input.type === "release") this.endGesture();
			return;
		}
		const hit = hitTest(this.document, input.x, input.y);
		const inside = hit !== undefined && hit.layer === pressed.layer;
		const over = inside ? hit.element : pressed.layer;
		const init = this.init(input);
		if (input.type !== "release") {
			dispatchEvent(over, new TuiPointerEvent("pointermove", init, { cancelable: true }), true);
			return;
		}
		dispatchEvent(over, new TuiPointerEvent("pointerup", init, { cancelable: true }), true);
		this.endGesture();
		// As in a browser, a dialog that closes on a click outside it closes when the press and the release were both on
		// its backdrop, and not after a drag from inside it.
		const { layer } = pressed;
		const clickedOutside = pressed.onBackdrop && inside && onBackdrop(layer, input);
		if (clickedOutside && layer instanceof Dialog && layer.closeOnOutsideClick) {
			if (dispatchEvent(layer, new TuiCancelEvent("outside"), false)) layer.close();
		}
		// As in a browser, only the main button clicks, and a release outside the layer sends no click into it.
		const target = inside && pressed.button === "left" ? commonAncestor(pressed.target, over) : undefined;
		if (target) {
			const detail = this.clickCount(target, input);
			dispatchEvent(target, new TuiPointerEvent("click", { ...init, detail }, { cancelable: true }), true);
		}
	}

	private inTopLayer(element: Element): boolean {
		return this.document.root[layoutSymbol].extras?.topLayer?.includes(element) === true;
	}

	private startScrollbarDrag(target: Element, input: PointerInput): boolean {
		if (input.button !== "left" || !(target instanceof ScrollView)) return false;
		const geometry = scrollbarGeometry(target, target.getBoundingClientRect());
		if (!geometry || input.x !== geometry.column) return false;
		if (input.y < geometry.trackTop || input.y >= geometry.trackTop + geometry.trackHeight) return false;
		const onThumb = input.y >= geometry.thumbTop && input.y < geometry.thumbTop + geometry.thumbHeight;
		const grabOffset = onThumb ? input.y - geometry.thumbTop : Math.floor(geometry.thumbHeight / 2);
		this.dragged = { view: target, grabOffset };
		target[scrollMetricsSymbol].dragged = true;
		if (!onThumb) this.dragTo(input.y);
		this.document.root[layoutSymbol].extras?.host?.requestRender();
		return true;
	}

	private dragTo(y: number): void {
		const { view, grabOffset } = this.dragged!;
		const geometry = scrollbarGeometry(view, view.getBoundingClientRect());
		if (geometry) view.scrollTop = scrollTopForThumb(geometry, y, grabOffset);
	}

	private endGesture(): void {
		if (this.dragged) {
			this.dragged.view[scrollMetricsSymbol].dragged = false;
			this.document.root[layoutSymbol].extras?.host?.requestRender();
		}
		this.dragged = undefined;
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
	 * the outermost first, as a browser does, whether the pointer moved or what is under it did.
	 */
	private updateHover(): void {
		const { position } = this;
		const hit = position ? hitTest(this.document, position.x, position.y) : undefined;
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

function scrollBy(document: TuiDocument, target: Element, layer: Element, delta: number): void {
	for (let element: Element | null = target; element; element = element.parent) {
		if (element instanceof ScrollView) {
			const { contentHeight, viewportHeight } = element[scrollMetricsSymbol];
			const max = Math.max(0, contentHeight - viewportHeight);
			const next = Math.max(0, Math.min(max, element.scrollTop + delta));
			if (next !== element.scrollTop) {
				element.scrollTop = next;
				return;
			}
			if (element.style.overscrollBehavior === "contain") return;
		}
		if (element === layer) break;
	}
	// While a modal dialog is open, the wheel scrolls nothing under it, so the faded content under the backdrop stays
	// still, even from a popover shown over the dialog.
	if (topLayerRects(document).some((rect) => rect.modal)) return;
	const page = document.scrollingElement;
	if (page) page.scrollTop += delta;
}

/** Whether the pointer is outside `layer`, on its backdrop, when the layer is a dialog. */
function onBackdrop(layer: Element, input: PointerInput): boolean {
	return layer instanceof Dialog && !contains(layer[layoutSymbol].rect, input.x, input.y);
}
