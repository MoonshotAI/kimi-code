import { getEventListeners } from "node:events";
import type { Element } from "./element.ts";

export interface EventInit {
	/** Whether the event goes back up from the target to the root; false by default. */
	readonly bubbles?: boolean;
	/** Whether preventDefault() cancels the event; false by default. */
	readonly cancelable?: boolean;
}

export interface CustomEventInit<TDetail = unknown> extends EventInit {
	readonly detail?: TDetail;
}

export interface ListenerOptions {
	readonly capture?: boolean;
	readonly once?: boolean;
	readonly signal?: AbortSignal;
}

export type PointerButton = "left" | "middle" | "right" | "none";

const PROPAGATION_STOPPED = 1;
const IMMEDIATE_STOPPED = 2;
const DEFAULT_PREVENTED = 4;

const currentTargetSymbol = Symbol("pi-tui.dom.currentTarget");
const targetSymbol = Symbol("pi-tui.dom.target");
const flagsSymbol = Symbol("pi-tui.dom.eventFlags");
const trustedSymbol = Symbol("pi-tui.dom.eventTrusted");
const phaseSymbol = Symbol("pi-tui.dom.eventPhase");
const pathSymbol = Symbol("pi-tui.dom.eventPath");
const listenersSymbol = Symbol("pi-tui.dom.listeners");
export const eventParentSymbol = Symbol("pi-tui.dom.eventParent");
export const eventMapSymbol = Symbol("pi-tui.dom.eventMap");

/**
 * An event that the document, or other code through `dispatchEvent`, sends to a target, as in a browser: down from the
 * root to the target, and back up to the root when it bubbles.
 *
 * Unlike in a browser, it has no `composed`, as there are no shadow trees, and none of the members that browsers keep
 * only for old code, such as `returnValue`.
 */
export class TuiEvent<out TCurrent = TuiEventTarget, out TTarget = TuiEventTarget> {
	static readonly NONE = 0;
	static readonly CAPTURING_PHASE = 1;
	static readonly AT_TARGET = 2;
	static readonly BUBBLING_PHASE = 3;

	readonly type: string;
	readonly bubbles: boolean;
	readonly cancelable: boolean;
	/** When the event was created, in milliseconds on the clock of performance.now(). */
	readonly timeStamp: number = performance.now();
	/** @internal */
	[targetSymbol]: TuiEventTarget | null = null;
	/** @internal */
	[currentTargetSymbol]: TuiEventTarget | null = null;
	/** @internal */
	[phaseSymbol]: number = TuiEvent.NONE;
	/** @internal */
	[pathSymbol]: readonly TuiEventTarget[] = [];
	/** @internal */
	[trustedSymbol] = false;
	/** @internal */
	[flagsSymbol] = 0;

	constructor(type: string, init: EventInit = {}) {
		this.type = type;
		this.bubbles = init.bubbles ?? false;
		this.cancelable = init.cancelable ?? false;
	}

	get NONE(): 0 {
		return TuiEvent.NONE;
	}

	get CAPTURING_PHASE(): 1 {
		return TuiEvent.CAPTURING_PHASE;
	}

	get AT_TARGET(): 2 {
		return TuiEvent.AT_TARGET;
	}

	get BUBBLING_PHASE(): 3 {
		return TuiEvent.BUBBLING_PHASE;
	}

	/** What the event was last sent to; null before that. */
	get target(): TTarget {
		return this[targetSymbol] as TTarget;
	}

	/** What the listener that runs was added to; null while the event is not being sent. */
	get currentTarget(): TCurrent {
		return this[currentTargetSymbol] as TCurrent;
	}

	/** Where the event is on its way: CAPTURING_PHASE, AT_TARGET or BUBBLING_PHASE; NONE while it is not being sent. */
	get eventPhase(): number {
		return this[phaseSymbol];
	}

	/** Whether the document sent the event, rather than other code through `dispatchEvent`. */
	get isTrusted(): boolean {
		return this[trustedSymbol];
	}

	get defaultPrevented(): boolean {
		return (this[flagsSymbol] & DEFAULT_PREVENTED) !== 0;
	}

	/** The target and its ancestors up to the root, as of when the event was sent; empty while it is not being sent. */
	composedPath(): TuiEventTarget[] {
		return this[pathSymbol].slice();
	}

	/**
	 * Stops what the document does after the event, and makes `dispatchEvent` return false, as in a browser; it does
	 * nothing to an event that is not cancelable.
	 */
	preventDefault(): void {
		if (this.cancelable) this[flagsSymbol] |= DEFAULT_PREVENTED;
	}

	stopPropagation(): void {
		this[flagsSymbol] |= PROPAGATION_STOPPED;
	}

	stopImmediatePropagation(): void {
		this[flagsSymbol] |= PROPAGATION_STOPPED | IMMEDIATE_STOPPED;
	}
}

/** An event that carries a value for its listeners in `detail`, null by default, as CustomEvent does in a browser. */
export class TuiCustomEvent<out TDetail = unknown, out TCurrent = TuiEventTarget> extends TuiEvent<TCurrent> {
	readonly detail: TDetail;

	constructor(type: string, init: CustomEventInit<TDetail> = {}) {
		super(type, init);
		this.detail = (init.detail ?? null) as TDetail;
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

	constructor(type: string, init: PointerEventInit, options: EventInit = {}) {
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
		return this.x - ((this[currentTargetSymbol] as Element | null)?.getBoundingClientRect().x ?? 0);
	}

	/** The row relative to the top edge of currentTarget. */
	get offsetY(): number {
		return this.y - ((this[currentTargetSymbol] as Element | null)?.getBoundingClientRect().y ?? 0);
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
		super("wheel", init, { bubbles: true, cancelable: true });
		this.deltaX = init.deltaX ?? 0;
		this.deltaY = init.deltaY;
	}
}

export type CancelReason = "escape" | "outside";

/** Sent before a popover or a dialog closes because of Escape or a click outside it; cancelling it keeps it open. */
export class TuiCancelEvent<out TCurrent = Element> extends TuiEvent<TCurrent, TCurrent> {
	readonly reason: CancelReason;

	constructor(reason: CancelReason) {
		super("cancel", { bubbles: false, cancelable: true });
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

	constructor(type: string, init: KeyboardEventInit, options: EventInit = { cancelable: true }) {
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

	constructor(text: string, options: EventInit = { cancelable: true }) {
		super("paste", options);
		this.text = text;
	}
}

/** Sent when an element gains or loses focus; relatedTarget is the element losing or receiving focus. */
export class TuiFocusEvent<out TCurrent = Element> extends TuiEvent<TCurrent, Element> {
	readonly relatedTarget: Element | null;

	constructor(type: "focus" | "blur" | "focusin" | "focusout", relatedTarget: Element | null = null) {
		super(type, { bubbles: type === "focusin" || type === "focusout", cancelable: false });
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
	scroll: TuiEvent<TSelf, Element>;
}

type Callback = (event: never) => void;

type AbortState = Pick<AbortSignal, "aborted">;

interface Listener {
	readonly type: string;
	readonly callback: Callback;
	readonly capture: boolean;
	readonly once: boolean;
	readonly abortState: AbortState | undefined;
	removed: boolean;
}

const NO_LISTENERS: readonly Listener[] = [];

type EventMapOf<Target extends TuiEventTarget> = Target[typeof eventMapSymbol];

/**
 * Something that listeners are added to and events are sent to, as EventTarget is in a browser. Every element is one,
 * and a class can extend it to send events of its own.
 *
 * Unlike in a browser:
 * - A listener is a function, not an object with a handleEvent() method.
 * - There is no `passive` option, as nothing scrolls before the listeners of a wheel event ran.
 * - An error that a listener throws is thrown again from a microtask, where a browser reports it to the window's error
 *   event. As in a browser, it stops neither the other listeners nor the code that sent the event.
 */
export class TuiEventTarget {
	declare readonly [eventMapSymbol]: object;
	/** @internal */
	[listenersSymbol]: readonly Listener[] = NO_LISTENERS;

	/** @internal */
	[eventParentSymbol](): TuiEventTarget | null {
		return null;
	}

	/**
	 * Runs `listener` for each event of this type that reaches the target, with `this` set to the target, as in a
	 * browser. Any name can be a type: next to the events of the document, code can send its own with `dispatchEvent`.
	 * `true` in place of the options is short for { capture: true }.
	 */
	addEventListener<K extends keyof EventMapOf<this>>(
		type: K,
		listener: (this: this, event: EventMapOf<this>[K]) => void,
		options?: ListenerOptions | boolean,
	): void;
	// The listener declares no `this`: its type would differ between the members of a union such as Input | TextArea,
	// and a call on a union needs a signature that its members share.
	addEventListener(
		type: string,
		listener: (event: TuiEvent) => void,
		options?: ListenerOptions | boolean,
	): void;
	addEventListener(type: string, callback: Callback, options: ListenerOptions | boolean = {}): void {
		const { capture = false, once = false, signal } = typeof options === "boolean" ? { capture: options } : options;
		if (signal?.aborted) return;
		const listeners = dropRemoved(this);
		if (findListener(listeners, type, callback, capture)) return;
		const abortState = signal && abortStateOf(signal);
		this[listenersSymbol] = [...listeners, { type, callback, capture, once, abortState, removed: false }];
	}

	/** Removes a listener that was added for the same type and with the same `capture`, as in a browser. */
	removeEventListener<K extends keyof EventMapOf<this>>(
		type: K,
		listener: (this: this, event: EventMapOf<this>[K]) => void,
		options?: { readonly capture?: boolean } | boolean,
	): void;
	removeEventListener(
		type: string,
		listener: (event: TuiEvent) => void,
		options?: { readonly capture?: boolean } | boolean,
	): void;
	removeEventListener(type: string, callback: Callback, options: { readonly capture?: boolean } | boolean = {}): void {
		const { capture = false } = typeof options === "boolean" ? { capture: options } : options;
		const listener = findListener(this[listenersSymbol], type, callback, capture);
		if (listener) removeListener(this, listener);
	}

	/**
	 * Sends the event to the target, as in a browser: runs the listeners on its way, and then returns false when one of
	 * them cancelled it. An event can be sent again, but not while its listeners run, which throws an InvalidStateError.
	 */
	dispatchEvent(event: TuiEvent<unknown, unknown>): boolean {
		if (event[phaseSymbol] !== TuiEvent.NONE) {
			throw new DOMException("The event is already being dispatched", "InvalidStateError");
		}
		event[trustedSymbol] = false;
		return dispatch(this, event);
	}
}

function findListener(
	listeners: readonly Listener[],
	type: string,
	callback: Callback,
	capture: boolean,
): Listener | undefined {
	return listeners.find(
		(listener) => listener.type === type && listener.callback === callback && listener.capture === capture,
	);
}

function isRemoved(listener: Listener): boolean {
	return listener.removed || listener.abortState?.aborted === true;
}

function removeListener(target: TuiEventTarget, listener: Listener): void {
	listener.removed = true;
	dropRemoved(target);
}

function dropRemoved(target: TuiEventTarget): readonly Listener[] {
	target[listenersSymbol] = target[listenersSymbol].filter((listener) => !isRemoved(listener));
	return target[listenersSymbol];
}

const abortStates = new WeakMap<AbortSignal, AbortState>();

/**
 * Right before a signal's abort listeners run, a browser removes the listeners added with that signal. Node has no hook
 * for that moment, so an abort listener that runs before all others marks it. `signal.aborted` would be too early for a
 * signal from AbortSignal.any(), as it turns true before the abort listeners of the source signals run.
 */
function abortStateOf(signal: AbortSignal): AbortState {
	const known = abortStates.get(signal);
	if (known) return known;
	if (getEventListeners(signal, "abort").length > 0) return signal;
	const state = { aborted: false };
	abortStates.set(signal, state);
	const onAbort = (event: Event): void => {
		if (!event.isTrusted) return;
		state.aborted = true;
		// Some versions of Node keep an aborted signal from AbortSignal.any() in memory while it has an abort listener.
		signal.removeEventListener("abort", onAbort);
	};
	signal.addEventListener("abort", onAbort);
	return state;
}

export function fireEvent(target: TuiEventTarget, event: TuiEvent<unknown, unknown>): boolean {
	event[trustedSymbol] = true;
	return dispatch(target, event);
}

function dispatch(target: TuiEventTarget, event: TuiEvent<unknown, unknown>): boolean {
	const path: TuiEventTarget[] = [];
	for (let next: TuiEventTarget | null = target; next; next = next[eventParentSymbol]()) path.push(next);
	event[targetSymbol] = target;
	event[pathSymbol] = path;
	for (const current of path.toReversed()) {
		event[phaseSymbol] = current === target ? TuiEvent.AT_TARGET : TuiEvent.CAPTURING_PHASE;
		invoke(current, event, true);
	}
	for (const current of event.bubbles ? path : [target]) {
		event[phaseSymbol] = current === target ? TuiEvent.AT_TARGET : TuiEvent.BUBBLING_PHASE;
		invoke(current, event, false);
	}
	event[phaseSymbol] = TuiEvent.NONE;
	event[currentTargetSymbol] = null;
	event[pathSymbol] = [];
	event[flagsSymbol] &= ~(PROPAGATION_STOPPED | IMMEDIATE_STOPPED);
	return !event.defaultPrevented;
}

function invoke(target: TuiEventTarget, event: TuiEvent<unknown, unknown>, capture: boolean): void {
	const listeners = target[listenersSymbol];
	if (listeners.length === 0 || stopped(event, PROPAGATION_STOPPED)) return;
	event[currentTargetSymbol] = target;
	for (const listener of listeners) {
		if (listener.abortState?.aborted) removeListener(target, listener);
		if (listener.removed || listener.type !== event.type || listener.capture !== capture) continue;
		if (listener.once) removeListener(target, listener);
		try {
			listener.callback.call(target, event as never);
		} catch (error) {
			queueMicrotask(() => {
				throw error;
			});
		}
		if (stopped(event, IMMEDIATE_STOPPED)) return;
	}
}
