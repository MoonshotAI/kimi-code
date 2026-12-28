import type { DocumentHost } from "./document.ts";
import {
	type Element,
	EMPTY_RECT,
	ensureExtras,
	hooksSymbol,
	hostOf,
	insetsOf,
	type LayoutExtras,
	layoutSymbol,
	markObservedWithin,
	queueResizeCheck,
	type Rect,
	type ResizeObservation,
	rendered,
	rootOf,
	ScrollView,
	scrollbarRows,
} from "./element.ts";

/** What a ResizeObserver tells about an element, as ResizeObserverEntry does in a browser. */
export interface ResizeObserverEntry {
	readonly target: Element;
	/**
	 * The element's content box in cells, as of the layout that reported it: x and y are its left and top padding, and
	 * width and height leave out its padding, its border and the column and row a ScrollView keeps for scroll bars.
	 */
	readonly contentRect: Rect;
}

export type ResizeObserverCallback = (entries: ResizeObserverEntry[], observer: ResizeObserver) => void;

const stateSymbol = Symbol("pi-tui.dom.resizeObserverState");

interface ObserverState {
	readonly callback: ResizeObserverCallback;
	readonly creationOrder: number;
	link: ResizeObservation["link"];
}

let observersMade = 0;
let observationsMade = 0;

/**
 * Tells when elements change size, as ResizeObserver does in a browser. Once a document is laid out, and before it is
 * painted, each observer's callback gets the elements it observes whose content box changed size since it was last
 * told about them, in the order it started to observe them; the observers are called in the order they were made.
 * Observing an element reports it on the next layout of its document, whatever its size. An element that is hidden,
 * not laid out or out of the document measures 0 by 0, so one that leaves the document is reported at that size. A
 * TuiDomScreen that stops takes its elements out of the document and reports them right away, since it lays out no
 * frame until it starts again.
 *
 * What the callbacks change is laid out again before the frame is painted, without asking for another frame, and the
 * elements that change size then are reported in the same frame if they are deeper in the tree than the shallowest
 * element the callbacks were last told about. The others are reported on the next frame, which ends a loop of
 * callbacks that keep resizing what they observe, as in a browser.
 *
 * Unlike a browser:
 * - It observes the content box only: observe() takes no options, and an entry has contentRect but no borderBoxSize,
 *   contentBoxSize or devicePixelContentBoxSize.
 * - Observing an element it already observes does nothing, as in Chrome, where the specification starts over.
 * - An element out of every document is reported once a document lays it out, not on the next frame.
 * - A Span measures 0 by 0, as an inline element does, and is reported only when it is observed in a document.
 * - Only the layouts of a document report sizes: laying an element out on its own, as renderElementToAnsiLines() does,
 *   reports nothing.
 * - An error that a callback throws does not stop the other callbacks or the frame, and the first one is thrown again
 *   from a microtask, where a browser reports it to the window's error event. Notifications left to the next frame
 *   report no error, where a browser reports one.
 * - The observer holds none of the elements it observes, which hold it instead: unobserve() and disconnect() are not
 *   needed for an element that is gone to be collected.
 */
export class ResizeObserver {
	/** @internal */
	readonly [stateSymbol]: ObserverState;

	constructor(callback: ResizeObserverCallback) {
		this[stateSymbol] = { callback, creationOrder: observersMade++, link: { observer: this } };
	}

	observe(target: Element): void {
		const node = target[layoutSymbol];
		const extras = ensureExtras(node);
		extras.resizeObservations ??= [];
		const observations = extras.resizeObservations;
		if (observations.some((observation) => observation.link.observer === this)) return;
		const { link } = this[stateSymbol];
		observations.push({ link, order: observationsMade++, width: undefined, height: undefined });
		if (!node.inline) {
			node.mayBeObserved = true;
			markObservedWithin(target.parentElement);
		}
		queueResizeCheck(target);
		hostOf(target)?.requestRender();
	}

	unobserve(target: Element): void {
		const node = target[layoutSymbol];
		const observations = node.extras?.resizeObservations;
		const index = observations?.findIndex((observation) => observation.link.observer === this) ?? -1;
		if (index < 0) return;
		observations!.splice(index, 1);
		if (observations!.length === 0) {
			node.extras!.resizeObservations = undefined;
			node.mayBeObserved = false;
		}
	}

	disconnect(): void {
		const state = this[stateSymbol];
		state.link.observer = undefined;
		state.link = { observer: this };
	}
}

interface PendingEntry {
	readonly order: number;
	readonly entry: ResizeObserverEntry;
}

export function deliverResizeObservations(root: Element, layOut: () => void): void {
	const extras = root[layoutSymbol].extras;
	const host = extras?.host;
	if (!extras || host === undefined) return;
	if (extras.pendingResizeChecks === undefined && extras.resizeLeavers === undefined) return;
	let shallowestReported = 0;
	let skipped: Element[] | undefined;
	let failure: { readonly error: unknown } | undefined;
	for (;;) {
		const broadcasts = new Map<ResizeObserver, PendingEntry[]>();
		let shallowest = Number.POSITIVE_INFINITY;
		for (const target of takePendingChecks(extras)) {
			const observations = pruneEndedObservations(target);
			if (observations === undefined) continue;
			const top = rootOf(target);
			if (top !== root && top[layoutSymbol].extras?.host !== undefined) continue;
			const contentRect = contentRectOf(target);
			const targetDepth = depthOf(target);
			for (const observation of observations) {
				if (observation.width === contentRect.width && observation.height === contentRect.height) continue;
				if (targetDepth <= shallowestReported) {
					skipped ??= [];
					skipped.push(target);
					break;
				}
				observation.width = contentRect.width;
				observation.height = contentRect.height;
				const observer = observation.link.observer!;
				let pending = broadcasts.get(observer);
				if (pending === undefined) {
					pending = [];
					broadcasts.set(observer, pending);
				}
				pending.push({ order: observation.order, entry: { target, contentRect } });
				shallowest = Math.min(shallowest, targetDepth);
			}
		}
		if (broadcasts.size === 0) break;
		const changed = capturingRenderRequests(extras, host, () => {
			const observers = [...broadcasts.keys()].sort(
				(a, b) => a[stateSymbol].creationOrder - b[stateSymbol].creationOrder,
			);
			for (const observer of observers) {
				const pending = broadcasts.get(observer)!.sort((a, b) => a.order - b.order);
				try {
					observer[stateSymbol].callback.call(
						observer,
						pending.map(({ entry }) => entry),
						observer,
					);
				} catch (error) {
					failure ??= { error };
				}
			}
		});
		shallowestReported = shallowest;
		if (!changed) break;
		layOut();
	}
	if (skipped) {
		for (const target of skipped) {
			if (rootOf(target) === root) queueResizeCheck(target);
			else (extras.resizeLeavers ??= []).push(new WeakRef(target));
		}
		host.requestRender();
	}
	if (failure !== undefined) {
		const { error } = failure;
		queueMicrotask(() => {
			throw error;
		});
	}
}

export function capturingRenderRequests(extras: LayoutExtras, host: DocumentHost, run: () => void): boolean {
	let requested = false;
	extras.host = Object.create(host, {
		requestRender: {
			value: () => {
				requested = true;
			},
		},
	}) as DocumentHost;
	try {
		run();
	} finally {
		extras.host = host;
	}
	return requested;
}

function takePendingChecks(extras: LayoutExtras): Set<Element> {
	const targets = extras.pendingResizeChecks ?? new Set<Element>();
	const leavers = extras.resizeLeavers;
	extras.pendingResizeChecks = undefined;
	extras.resizeLeavers = undefined;
	for (const leaver of leavers ?? []) {
		const target = leaver.deref();
		if (target) targets.add(target);
	}
	return targets;
}

function pruneEndedObservations(target: Element): readonly ResizeObservation[] | undefined {
	const node = target[layoutSymbol];
	const observations = node.extras?.resizeObservations;
	const live = (observation: ResizeObservation): boolean => observation.link.observer !== undefined;
	if (observations?.every(live)) return observations;
	const kept = observations?.filter(live) ?? [];
	if (kept.length > 0) {
		node.extras!.resizeObservations = kept;
		return kept;
	}
	if (node.extras) node.extras.resizeObservations = undefined;
	node.mayBeObserved = false;
	return undefined;
}

const NO_SIZE: Rect = Object.freeze({ x: 0, y: 0, width: 0, height: 0 });

function contentRectOf(target: Element): Rect {
	if (!laidOut(target) || !rendered(target)) return NO_SIZE;
	const { rect, style } = target[layoutSymbol];
	const insets = insetsOf(style);
	const view = target instanceof ScrollView ? target : undefined;
	const width = view ? view[hooksSymbol].contentWidth(rect.width) : rect.width;
	const height = view ? rect.height - scrollbarRows(view) : rect.height;
	return Object.freeze({
		x: style.paddingLeft ?? 0,
		y: style.paddingTop ?? 0,
		width: Math.max(0, width - insets.left - insets.right),
		height: Math.max(0, height - insets.top - insets.bottom),
	});
}

function laidOut(element: Element): boolean {
	for (let current: Element | null = element; current; current = current.parentElement) {
		const node = current[layoutSymbol];
		if (node.rect === EMPTY_RECT) return false;
		if (node.topLayer) return true;
	}
	return true;
}

function depthOf(element: Element): number {
	let depth = 1;
	for (let parent = element.parentElement; parent; parent = parent.parentElement) depth++;
	return depth;
}
