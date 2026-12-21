import {
	Box,
	type BoxStyle,
	captureFocusSnapshot,
	dispatchEvent,
	type Element,
	findInitialFocus,
	hooksSymbol,
	hostOf,
	invalidateLayout,
	layoutSymbol,
	nearestTopLayerOf,
	type Rect,
	rendered,
	restoreFocusSnapshot,
	retargetTopLayerFocus,
	rootOf,
	type SavedFocus,
	type TopLayerHooks,
	topLayerOf,
	topModalOf,
} from "./element.ts";
import { type ElementEventMap, type ListenerOptions, type TuiCancelEvent, TuiEvent } from "./events.ts";
import { clearLayout, intrinsicWidth, limitSize, naturalHeight } from "./layout.ts";

/** Box styles; a dialog goes where the screen puts it, so it takes no position or insets. */
export type DialogStyle = Omit<BoxStyle, "position" | "top" | "right" | "bottom" | "left">;

export interface DialogEventMap<TSelf = Dialog> extends ElementEventMap<TSelf> {
	/** Sent when Escape or a click on the backdrop is about to close the dialog; preventDefault() keeps it open. Does not bubble. */
	cancel: TuiCancelEvent<TSelf>;
	/** Sent after the dialog closed, whatever closed it except leaving its document. Does not bubble. */
	close: TuiEvent<TSelf, TSelf>;
}

/**
 * The columns a dialog keeps free at each side of the screen, and the rows above and below it, as a browser keeps a
 * modal dialog 1em and 3px away from the edges of the viewport.
 */
const SCREEN_GAP_COLUMNS = 2;
const SCREEN_GAP_ROWS = 1;

/**
 * A box shown modally over everything else, in the document's top layer, as a browser shows a dialog with showModal():
 * it takes no room in its parent and goes centered on the screen, as large as its content, and at most the screen less
 * 2 columns at each side and a row above and below.
 *
 * While it is open, the rest of the document and what the top layer shows under it are inert. Pointer events outside
 * the dialog go to the dialog itself, as a browser sends events on a dialog's backdrop, and the host's components get
 * none. The wheel there scrolls nothing. Once the terminal reported its background, a backdrop fades what is under
 * the dialog toward it, and images under it do not show. Its own text can be selected as the page's: a press in it with
 * the main button that no pointerdown listener cancelled starts a selection, which stays in the dialog.
 *
 * showModal() focuses the first visible focusable descendant with autoFocus, or the first focusable descendant, or the
 * dialog itself, and close() restores the focus that was active before showModal().
 */
export class Dialog extends Box {
	declare readonly style: DialogStyle;
	/** @internal */
	override readonly [hooksSymbol]: TopLayerHooks = {
		modal: true,
		placeInTopLayer: (columns, rows) => this.placeInTopLayer(columns, rows),
		leaveTopLayer: () => this.leaveTopLayer(),
		savedFocus: () => this.savedFocus,
		retargetSavedFocus: (closingLayer, fallback) => this.retargetSavedFocus(closingLayer, fallback),
	};
	/**
	 * Whether a click on the backdrop closes the dialog, after a cancel event nobody cancelled: a press and a release
	 * both outside it, as a browser's closedby="any" does. A drag from inside the dialog that ends outside it does not.
	 */
	closeOnOutsideClick = false;
	/** Whether pressing Escape dispatches cancel ("escape") and closes the dialog when not prevented. */
	closeOnEscape = true;
	private shown = false;
	private savedFocus: SavedFocus = { kind: "none" };

	constructor() {
		super();
		this[layoutSymbol].topLayer = true;
		this[layoutSymbol].focusable = true;
	}

	get open(): boolean {
		return this.shown;
	}

	/**
	 * Shows the dialog on top of the top layer and makes everything under it inert. It has to be in a document. Showing
	 * an open dialog does nothing, and does not move it to the top.
	 */
	showModal(): void {
		if (this.shown) return;
		const root = rootOf(this);
		if (!root[layoutSymbol].extras?.host) throw new Error("A Dialog has to be in a document to be shown");
		this.savedFocus = captureFocusSnapshot(root);
		this.shown = true;
		topLayerOf(root).push(this);
		(findInitialFocus(this, false) ?? this).focus();
		invalidateLayout(this)?.requestRender();
	}

	/** Closes the dialog, restores prior focus when focus was in it, and sends close. */
	close(): void {
		if (!this.shown) return;
		const root = rootOf(this);
		const active = root[layoutSymbol].extras?.activeElement ?? null;
		const wasTopModal = topModalOf(root) === this;
		const hadFocus = (active !== null && nearestTopLayerOf(active) === this) || (active === null && wasTopModal);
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

	override addEventListener<K extends keyof DialogEventMap<this>>(
		type: K,
		listener: (event: DialogEventMap<this>[K]) => void,
		options?: ListenerOptions,
	): void {
		super.addEventListener(type as keyof ElementEventMap<this>, listener as never, options);
	}

	override removeEventListener<K extends keyof DialogEventMap<this>>(
		type: K,
		listener: (event: DialogEventMap<this>[K]) => void,
		options?: { readonly capture?: boolean },
	): void {
		super.removeEventListener(type as keyof ElementEventMap<this>, listener as never, options);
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
		const room = { width: columns - 2 * SCREEN_GAP_COLUMNS, height: rows - 2 * SCREEN_GAP_ROWS };
		if (room.width <= 0 || room.height <= 0 || !rendered(this)) return undefined;
		const { style } = this;
		const width = Math.min(
			room.width,
			limitSize(style.width ?? intrinsicWidth(this, room.width), style.minWidth, style.maxWidth),
		);
		const height = Math.min(
			room.height,
			limitSize(style.height ?? naturalHeight(this, width), style.minHeight, style.maxHeight),
		);
		if (width <= 0 || height <= 0) return undefined;
		return { x: Math.floor((columns - width) / 2), y: Math.floor((rows - height) / 2), width, height };
	}
}
