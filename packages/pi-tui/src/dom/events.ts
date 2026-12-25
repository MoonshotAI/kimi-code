import type { Element } from "./element.ts";

export interface ListenerOptions {
	readonly capture?: boolean;
	readonly once?: boolean;
	readonly signal?: AbortSignal;
}

export type PointerButton = "left" | "middle" | "right" | "none";

const PROPAGATION_STOPPED = 1;
const IMMEDIATE_STOPPED = 2;
const DEFAULT_PREVENTED = 4;

export const currentTargetSymbol = Symbol("pi-tui.dom.currentTarget");
export const targetSymbol = Symbol("pi-tui.dom.target");
const flagsSymbol = Symbol("pi-tui.dom.eventFlags");
const cancelableSymbol = Symbol("pi-tui.dom.cancelable");

/** An event the document sends to an element, as a browser does: down from the root, at the target, and back up. */
export class TuiEvent<out TCurrent = Element, out TTarget = Element> {
	readonly type: string;
	/** @internal */
	[targetSymbol]: Element | null = null;
	/** @internal */
	[currentTargetSymbol]: Element | null = null;
	/** @internal */
	readonly [cancelableSymbol]: boolean;
	/** @internal */
	[flagsSymbol] = 0;

	constructor(type: string, options: { readonly cancelable?: boolean } = {}) {
		this.type = type;
		this[cancelableSymbol] = options.cancelable ?? false;
	}

	get target(): TTarget {
		return this[targetSymbol] as TTarget;
	}

	get currentTarget(): TCurrent {
		return this[currentTargetSymbol] as TCurrent;
	}

	get defaultPrevented(): boolean {
		return (this[flagsSymbol] & DEFAULT_PREVENTED) !== 0;
	}

	/** Stops what the document does after the event, as in a browser; it does nothing to one it cannot cancel. */
	preventDefault(): void {
		if (this[cancelableSymbol]) this[flagsSymbol] |= DEFAULT_PREVENTED;
	}

	stopPropagation(): void {
		this[flagsSymbol] |= PROPAGATION_STOPPED;
	}

	stopImmediatePropagation(): void {
		this[flagsSymbol] |= PROPAGATION_STOPPED | IMMEDIATE_STOPPED;
	}
}

function stopped(event: TuiEvent<unknown, unknown>, flag: number): boolean {
	return (event[flagsSymbol] & flag) !== 0;
}

export interface PointerEventInit {
	readonly x: number;
	readonly y: number;
	readonly button?: PointerButton;
	readonly buttons?: number;
	readonly detail?: number;
	readonly shiftKey?: boolean;
	readonly altKey?: boolean;
	readonly ctrlKey?: boolean;
}

/** A pointer event at a cell of the terminal, in 0-based columns and rows from its top left corner. */
export class TuiPointerEvent<out TCurrent = Element> extends TuiEvent<TCurrent, Element> {
	readonly x: number;
	readonly y: number;
	readonly button: PointerButton;
	/** The buttons held down: 1 for left, 2 for right, 4 for middle, as in a browser. */
	readonly buttons: number;
	/** For a click, how many clicks in a row it ends; 0 for other events. */
	readonly detail: number;
	readonly shiftKey: boolean;
	readonly altKey: boolean;
	readonly ctrlKey: boolean;
	/** Terminals do not report the Meta key with the pointer, so it is always false. */
	readonly metaKey = false;

	constructor(type: string, init: PointerEventInit, options: { readonly cancelable?: boolean } = {}) {
		super(type, options);
		this.x = init.x;
		this.y = init.y;
		this.button = init.button ?? "none";
		this.buttons = init.buttons ?? 0;
		this.detail = init.detail ?? 0;
		this.shiftKey = init.shiftKey ?? false;
		this.altKey = init.altKey ?? false;
		this.ctrlKey = init.ctrlKey ?? false;
	}

	/** The column relative to the left edge of currentTarget. */
	get offsetX(): number {
		return this.x - (this[currentTargetSymbol]?.getBoundingClientRect().x ?? 0);
	}

	/** The row relative to the top edge of currentTarget. */
	get offsetY(): number {
		return this.y - (this[currentTargetSymbol]?.getBoundingClientRect().y ?? 0);
	}
}

/**
 * A turn of the mouse wheel: deltaX, in columns, is positive when the content should move left to show what is right of
 * it, and deltaY, in rows, is positive when the content should move up to show what is below.
 */
export class TuiWheelEvent<out TCurrent = Element> extends TuiPointerEvent<TCurrent> {
	readonly deltaX: number;
	readonly deltaY: number;

	constructor(init: PointerEventInit & { readonly deltaX?: number; readonly deltaY: number }) {
		super("wheel", init, { cancelable: true });
		this.deltaX = init.deltaX ?? 0;
		this.deltaY = init.deltaY;
	}
}

export type CancelReason = "escape" | "outside";

/** Sent before a popover or a dialog closes because of Escape or a click outside it; cancelling it keeps it open. */
export class TuiCancelEvent<out TCurrent = Element> extends TuiEvent<TCurrent, TCurrent> {
	readonly reason: CancelReason;

	constructor(reason: CancelReason) {
		super("cancel", { cancelable: true });
		this.reason = reason;
	}
}

export interface KeyboardEventInit {
	readonly key: string;
	readonly sequence: string;
	readonly repeat?: boolean;
	readonly shiftKey?: boolean;
	readonly altKey?: boolean;
	readonly ctrlKey?: boolean;
	readonly metaKey?: boolean;
}

/**
 * A keyboard press sent to the focused element: `key` uses Web KeyboardEvent.key names, while `sequence` holds what
 * the terminal sent, for matchesKey() and KeybindingsManager.
 */
export class TuiKeyboardEvent<out TCurrent = Element> extends TuiEvent<TCurrent, Element> {
	readonly key: string;
	readonly sequence: string;
	readonly repeat: boolean;
	readonly shiftKey: boolean;
	readonly altKey: boolean;
	readonly ctrlKey: boolean;
	readonly metaKey: boolean;

	constructor(type: string, init: KeyboardEventInit, options: { readonly cancelable?: boolean } = { cancelable: true }) {
		super(type, options);
		this.key = init.key;
		this.sequence = init.sequence;
		this.repeat = init.repeat ?? false;
		this.shiftKey = init.shiftKey ?? false;
		this.altKey = init.altKey ?? false;
		this.ctrlKey = init.ctrlKey ?? false;
		this.metaKey = init.metaKey ?? false;
	}
}

/** Bracketed paste delivered to the focused element; preventDefault() suppresses built-in text insertion. */
export class TuiPasteEvent<out TCurrent = Element> extends TuiEvent<TCurrent, Element> {
	readonly text: string;

	constructor(text: string, options: { readonly cancelable?: boolean } = { cancelable: true }) {
		super("paste", options);
		this.text = text;
	}
}

/** Sent when an element gains or loses focus; relatedTarget is the element losing or receiving focus. */
export class TuiFocusEvent<out TCurrent = Element> extends TuiEvent<TCurrent, Element> {
	readonly relatedTarget: Element | null;

	constructor(type: "focus" | "blur" | "focusin" | "focusout", relatedTarget: Element | null = null) {
		super(type, { cancelable: false });
		this.relatedTarget = relatedTarget;
	}
}

export interface ElementEventMap<TSelf = Element> {
	click: TuiPointerEvent<TSelf>;
	pointerdown: TuiPointerEvent<TSelf>;
	pointerup: TuiPointerEvent<TSelf>;
	pointermove: TuiPointerEvent<TSelf>;
	pointerenter: TuiPointerEvent<TSelf>;
	pointerleave: TuiPointerEvent<TSelf>;
	wheel: TuiWheelEvent<TSelf>;
	keydown: TuiKeyboardEvent<TSelf>;
	paste: TuiPasteEvent<TSelf>;
	focus: TuiFocusEvent<TSelf>;
	blur: TuiFocusEvent<TSelf>;
	focusin: TuiFocusEvent<TSelf>;
	focusout: TuiFocusEvent<TSelf>;
	/**
	 * Sent to a ScrollView before a frame that shows it scrolled is painted, and to a TextArea after a frame in which it
	 * scrolled; see there. It does not bubble, so a listener here gets the ones of the elements inside only with
	 * capture: true.
	 */
	scroll: TuiEvent<TSelf>;
}

interface Listener {
	readonly type: string;
	readonly callback: (event: never) => void;
	readonly capture: boolean;
	readonly once: boolean;
	removed: boolean;
	abort: (() => void) | undefined;
}

export type Listeners = Listener[];

export function addListener(
	listeners: Listeners,
	type: string,
	callback: (event: never) => void,
	options: ListenerOptions | undefined,
): void {
	const capture = options?.capture ?? false;
	const { signal } = options ?? {};
	if (signal?.aborted) return;
	if (listeners.some((listener) => matches(listener, type, callback, capture))) return;
	const once = options?.once ?? false;
	const listener: Listener = { type, callback, capture, once, removed: false, abort: undefined };
	if (signal) {
		const abort = (): void => removeListener(listeners, type, callback, capture);
		listener.abort = () => signal.removeEventListener("abort", abort);
		signal.addEventListener("abort", abort, { once: true });
	}
	listeners.push(listener);
}

export function removeListener(
	listeners: Listeners,
	type: string,
	callback: (event: never) => void,
	capture: boolean,
): void {
	const index = listeners.findIndex((listener) => matches(listener, type, callback, capture));
	if (index < 0) return;
	const [listener] = listeners.splice(index, 1);
	listener!.removed = true;
	listener!.abort?.();
}

function matches(listener: Listener, type: string, callback: (event: never) => void, capture: boolean): boolean {
	return listener.type === type && listener.callback === callback && listener.capture === capture;
}

/**
 * Sends the event along the target's ancestors: capture listeners from the root down, then the target's own
 * listeners, then, for an event that bubbles, the other listeners from the target's parent up. Returns false when a
 * listener cancelled it.
 */
export function dispatch(
	target: Element,
	event: TuiEvent<unknown, unknown>,
	bubbles: boolean,
	listenersOf: (element: Element) => Listeners | undefined,
): boolean {
	const path: Element[] = [];
	for (let element: Element | null = target; element; element = element.parent) path.push(element);
	event[targetSymbol] = target;
	for (let index = path.length - 1; index > 0 && !stopped(event, PROPAGATION_STOPPED); index--) {
		invoke(path[index]!, event, listenersOf, true);
	}
	if (!stopped(event, PROPAGATION_STOPPED)) invoke(target, event, listenersOf, true);
	if (!stopped(event, PROPAGATION_STOPPED)) invoke(target, event, listenersOf, false);
	for (let index = 1; bubbles && index < path.length && !stopped(event, PROPAGATION_STOPPED); index++) {
		invoke(path[index]!, event, listenersOf, false);
	}
	event[currentTargetSymbol] = null;
	return !event.defaultPrevented;
}

function invoke(
	element: Element,
	event: TuiEvent<unknown, unknown>,
	listenersOf: (element: Element) => Listeners | undefined,
	capture: boolean,
): void {
	const listeners = listenersOf(element);
	if (!listeners || listeners.length === 0) return;
	event[currentTargetSymbol] = element;
	for (const listener of listeners.slice()) {
		if (listener.removed || listener.type !== event.type || listener.capture !== capture) continue;
		if (listener.once) removeListener(listeners, listener.type, listener.callback, listener.capture);
		(listener.callback as (event: TuiEvent<unknown, unknown>) => void)(event);
		if (stopped(event, IMMEDIATE_STOPPED)) return;
	}
}
