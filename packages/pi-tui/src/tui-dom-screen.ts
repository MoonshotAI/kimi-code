import type { AltScreenSearchComponent } from "./alt-screen-search.ts";
import { installAnimationFrameGlobals } from "./animation-frame.ts";
import type { TerminalColorMode } from "./colors.ts";
import type { ScrollView } from "./components/scroll-view.ts";
import { type AnsiComponentElement, isDomComponent, renderedSymbol } from "./dom/ansi-component-element.ts";
import { applyEscapeCodes, type ParsedLine, type Pen, parseAnsiLine } from "./dom/ansi-line.ts";
import { CellBuffer, CONTINUATION, SPACE } from "./dom/cell-buffer.ts";
import { Dialog } from "./dom/dialog.ts";
import {
	endDocumentFrame,
	paintTopLayer,
	paintTree,
	setTerminalColors,
	TuiDocument,
	topLayerRects,
} from "./dom/document.ts";
import {
	canFocusElement,
	clearActiveElement,
	collapseSelectionSymbol,
	type ConcreteCursor,
	dispatchEvent,
	type Element,
	findInitialFocus,
	isFocusedElement,
	layoutSymbol,
	moveFocusByTab,
	nearestTopLayerOf,
	placedRectSymbol,
	type Rect,
	selectableWithin,
	setInputModality,
	startDocument,
	stopDocument,
	topLayerHooksOf,
	topLayerOf,
	topModalOf,
} from "./dom/element.ts";
import { TuiCancelEvent, TuiKeyboardEvent, TuiPasteEvent, type TuiPointerEvent } from "./dom/events.ts";
import { FramePresenter } from "./dom/frame-presenter.ts";
import { paintHighlights, setHighlights } from "./dom/highlight.ts";
import { type FrameLayer, type ImagePlacement, placeImageLine, uncoveredImages } from "./dom/image-placement.ts";
import { LegacyComponentBridge } from "./dom/legacy-bridge.ts";
import { DocumentPointer, type PointerRoute } from "./dom/pointer.ts";
import { Popover } from "./dom/popover.ts";
import { deliverResizeObservations } from "./dom/resize-observer.ts";
import { ElementSelectionModel, PageSelection } from "./dom/selection.ts";
import { handleKeySymbol, handlePasteSymbol, TextControl } from "./dom/text-control.ts";
import { decodePastedControlKeys, describeKeyEvent, isKeyRelease, matchesKey } from "./keys.ts";
import {
	getScrollbarPaint,
	type LayoutBox,
	type LayoutFrame,
	type LayoutRenderCache,
	paintScrollbarCell,
	type ScrollbarPaint,
	scrollbarGlyph,
} from "./layout.ts";
import { splitInputSequences } from "./stdin-buffer.ts";
import type { TerminalColors } from "./terminal-colors.ts";
import { getTerminalColorMode, isImageLine } from "./terminal-image.ts";
import type { Terminal } from "./terminal.ts";
import {
	type Component,
	CURSOR_MARKER,
	type OverlayHandle,
	type OverlayOptions,
	type TuiMouseEvent,
	type TuiStopOptions,
} from "./tui.ts";
import {
	AltScreenTuiBase,
	canScrollSidewaysSymbol,
	clickCancelledSymbol,
	createSearchIndexSymbol,
	openedSearchSymbol,
	type ScreenFrame,
	scrollSidewaysSymbol,
	type SearchBox,
	type SearchBoxActions,
	type SearchIndex,
	showSearchBoxSymbol,
	type TuiAltScreenOptions,
} from "./tui-alt-screen.ts";
import { ElementSearchIndex, SearchBoxElement, type SearchBoxPart } from "./tui-dom-search.ts";
import { ansiCodeLength, getOsc8LinkAtColumn, stripTerminalSequences, visibleWidth } from "./utils.ts";

export interface TuiDomScreenOptions
	extends Pick<
		TuiAltScreenOptions,
		| "openUrl"
		| "refocusMouseGuardMs"
		| "copyOnSelect"
		| "wheelScrollLines"
		| "onRightClickPaste"
		| "labels"
	> {
	/** The colors the terminal shows, which colors are written down to. Defaults to what the environment reports. */
	colorMode?: TerminalColorMode;
	/**
	 * Copies selected text to the system clipboard, and resolves to `true` once it copied it. Without it, the selection
	 * is copied with an OSC 52 write. Unlike TuiAltScreen, which flashes how a copy went, the screen shows nothing about
	 * it, as a browser shows nothing when a page copies: a page that wants a notice shows its own from here.
	 */
	copySelection?: (text: string) => Promise<boolean | string>;
}

/** How long a terminal has to report its colors before frames are painted without the ones it has not reported. */
const TERMINAL_COLORS_TIMEOUT_MS = 1000;
const BRACKETED_PASTE_START = "\x1b[200~";
const BRACKETED_PASTE_END = "\x1b[201~";
const RESET_POINTER_CURSOR = "\x1b]22;\x1b\\";
const EXIT_RESET_POINTER_CURSOR = "\x1b]22;text\x1b\\\x1b]22;\x1b\\";
/** Asks the terminal for its status, which it answers with STATUS_OK once it has read all that was written before. */
const STATUS_QUERY = "\x1b[5n";
const STATUS_OK = "\x1b[0n";
/** How long to wait for the terminal to read a frame before the next one is written anyway, as a reply can get lost. */
const FRAME_REPLY_TIMEOUT_MS = 250;
installAnimationFrameGlobals();

const TMUX_PASTED_NEWLINE_RE = /\x1b\[(?:13(?:;1)?(?::1)?u|27;1;13~)/g;

class StyleCodes {
	private readonly codes: string;
	private readonly from: Pen = { fg: -1, bg: -1, attrs: -1, link: "" };
	private readonly to: Pen = { fg: 0, bg: 0, attrs: 0, link: "" };

	constructor(codes: string) {
		this.codes = codes;
	}

	restyle(buffer: CellBuffer, index: number): void {
		const { from, to } = this;
		const fg = buffer.fg[index]!;
		const bg = buffer.bg[index]!;
		const attrs = buffer.attrs[index]!;
		const link = buffer.links[index]!;
		if (fg !== from.fg || bg !== from.bg || attrs !== from.attrs || link !== from.link) {
			from.fg = to.fg = fg;
			from.bg = to.bg = bg;
			from.attrs = to.attrs = attrs;
			from.link = to.link = link;
			applyEscapeCodes(to, this.codes);
		}
		buffer.fg[index] = to.fg;
		buffer.bg[index] = to.bg;
		buffer.attrs[index] = to.attrs;
		buffer.links[index] = to.link;
	}
}

interface ScrollbarGlyph {
	readonly char: string;
	readonly style: StyleCodes;
}

/** A scroll bar a frame drew, in the rows of the document, with the view it scrolls. */
interface DrawnScrollbar extends ScrollbarPaint {
	readonly view: ScrollView;
}

class FrameCache<T> {
	private readonly create: (key: string) => T;
	private current = new Map<string, T>();
	private last = new Map<string, T>();
	private beforeLast = new Map<string, T>();

	constructor(create: (key: string) => T) {
		this.create = create;
	}

	get(key: string): T {
		let value = this.current.get(key);
		if (value === undefined) {
			value = this.last.get(key) ?? this.beforeLast.get(key) ?? this.create(key);
			this.current.set(key, value);
		}
		return value;
	}

	endFrame(): void {
		this.beforeLast = this.last;
		this.last = this.current;
		this.current = new Map();
	}
}

/**
 * Alternate-screen TUI that lays out and paints a TuiDocument into terminal cells.
 *
 * The component tree the TUI itself holds - the layout root, or its children inside a scrolling viewport - is
 * projected onto elements of the document, which lay it out into the frame TuiAltScreen lays out for the same tree.
 * Everything else works as in TuiAltScreen, on that frame, except text selection, search, jumping between prompts,
 * overlays, flash messages and the scroll-to-end indicator. Selection selects the text of the elements, as a browser
 * selects the text of a page, and of a dialog. Search finds matches in the text of the elements in the primary scroll
 * view and highlights them where the elements show that text, and its box is an element of the top layer, above all
 * else there. As a browser leaves notices and panels to the page, the screen draws no overlays or scroll-to-end
 * indicator, flashes no messages and does not tell how a copy went: the page shows those as elements, in a Popover or a
 * Dialog. Each frame paints the rows of the components, then the document's own elements over them and the search
 * highlights on their text, then the scroll bars and selection, then the document's top layer, with the selection in a
 * dialog right over the dialog. Pointer events go to the element under the pointer: in the top layer first; then a
 * scroll view's element under its scroll bar, where TuiAltScreen gives the event to it; then the rest of the
 * document. Those over the rest then go on as in TuiAltScreen, unless a listener cancelled them: a press selects
 * text and goes to the components, a click opens a link, and the wheel scrolls up and down. In the top layer or not, a
 * press on the scroll bar of a view of the document drags the bar instead, unless a listener cancelled its pointerdown,
 * and over a view that scrolls sideways, the sideways wheel and the wheel with Shift held scroll it sideways. The keys
 * that jump between prompts in TuiAltScreen go on to the document instead, and while no element has the focus, a key
 * press or a paste goes to the root first, as a browser sends it to the body, and on to the focused component unless a
 * listener cancelled it or moved the focus to an element. Tab and Shift+Tab move the focus between the elements, unless
 * a listener cancelled the key or a component that is not made of elements has the focus.
 */
export class TuiDomScreen extends AltScreenTuiBase {
	readonly document: TuiDocument;
	private readonly presenter: FramePresenter;
	private readonly bridge = new LegacyComponentBridge({ requestViewRender: () => this.requestViewRender() });
	private buffer: CellBuffer | undefined;
	private previousBuffer: CellBuffer | undefined;
	private presentedWidth = 0;
	private presentedHeight = 0;
	private contentRows = new FrameCache(parseAnsiLine);
	private readonly scrollbarGlyphs = new FrameCache(parseScrollbarGlyph);
	private images: readonly ImagePlacement[] = [];
	private contentOffset = 0;
	private scrollbars: readonly DrawnScrollbar[] = [];
	/** Counts the layouts that read the content anew, rather than the output of the frame before. */
	private contentLayouts = 0;
	private searchBox: SearchBoxElement | undefined;
	private searchComponent: AltScreenSearchComponent | undefined;
	private searchOverlay: SearchBox | undefined;
	/** The element of the focused component, once what has autoFocus in it was focused or the focus was in it anyway. */
	private focusedBox: Element | undefined;
	private inLayoutPass = false;
	private running = false;
	/** Whether a frame is being laid out or drawn, or a layout that something asked for between frames. */
	private layingOut = false;
	/** What the components rendered for a layout between frames, for the next frame unless they change until then. */
	private outputForFrame: LayoutRenderCache | undefined;
	private syncingFocusDepth = 0;
	private inDomPaste = false;
	private domPasteBuffer = "";
	private readonly selectionModel: ElementSelectionModel;
	private readonly pointer: DocumentPointer;
	private emittedCursor: ConcreteCursor | undefined = undefined;
	private cursorTouched = false;
	/** Whether the terminal answers STATUS_QUERY; until it did once, frames neither ask nor wait. */
	private dsrSupported = false;
	/** Whether a frame was written that the terminal has not reported to have read. */
	private frameInFlight = false;
	/** The replies still to come. They come in order, so the last one is for the frame in flight. */
	private repliesDue = 0;
	private frameReplyTimer: NodeJS.Timeout | undefined;
	private lostReplyTimer: NodeJS.Timeout | undefined;
	/** Whether a frame was held back while another was in flight. */
	private frameHeld = false;
	protected override readonly textSelection: PageSelection;

	constructor(terminal: Terminal, options: TuiDomScreenOptions = {}) {
		super(terminal, undefined, undefined, options);
		const colorMode = options.colorMode ?? getTerminalColorMode();
		this.presenter = new FramePresenter(colorMode);
		this.document = new TuiDocument({
			requestRender: () => {
				if (!this.inLayoutPass) this.requestRender();
			},
			colorMode,
			showHardwareCursor: () => this.getShowHardwareCursor(),
			onDomFocusChange: (active) => this.handleDomFocusChange(active),
			captureLegacyFocus: () => this.captureLegacyFocus(),
			copyToClipboard: (text) => {
				void this.copyTextToClipboard(text);
			},
			copyOnSelect: () => this.getCopyOnSelect(),
			flushLayout: () => this.flushLayout(),
		});
		this.onTerminalColorSchemeChange(() => this.queryDocumentColors());
		this.selectionModel = new ElementSelectionModel(
			this.document,
			() => this.buffer,
			(x, y) => scrollbarAt(this.scrollbars, y, x) !== undefined,
		);
		this.textSelection = new PageSelection(this.document, this.selectionModel);
		this.pointer = new DocumentPointer(this.document, (x, y) => this.coverAt(x, y));
	}

	/**
	 * The element that shows a component of the layout in the last frame, so that elements of the document, such as a
	 * Popover, can be placed against components that are not elements yet.
	 */
	elementOf(component: Component): Element | undefined {
		return this.bridge.elementOf(component);
	}

	/** Throws, as the screen draws no overlays of components: show a Popover or a Dialog of the document instead. */
	override showOverlay(component: Component, options?: OverlayOptions): OverlayHandle {
		if (component !== this.searchComponent) {
			throw new Error("TuiDomScreen draws no overlays: show a Popover or a Dialog of its document instead");
		}
		return super.showOverlay(component, options);
	}

	/** Throws, as the screen flashes no messages: show a Popover of the document instead. */
	override flash(): void {
		throw new Error("TuiDomScreen flashes no messages: show a Popover of its document instead");
	}

	override getFocusedComponent(): Component | null {
		const active = this.document.activeElement;
		if (active !== null && nearestTopLayerOf(active) === undefined) {
			const owner = this.bridge.focusableOwnerOf(active);
			if (owner !== undefined) return owner;
		}
		return super.getFocusedComponent();
	}

	override setFocus(component: Component | null): void {
		if (this.syncingFocusDepth > 0) {
			super.setFocus(component);
			return;
		}
		if (component !== null && component === this.searchComponent) {
			this.whileSyncingFocus(() => super.setFocus(component));
			this.searchBox?.focusInput();
			return;
		}
		this.whileSyncingFocus(() => {
			if (component !== null) {
				for (const element of topLayerOf(this.document.root).toReversed()) {
					if (element instanceof Dialog) element.close();
				}
			}
			const active = this.document.activeElement;
			const box = component === null ? undefined : this.bridge.elementOf(component);
			const keepsFocus = active !== null && nearestTopLayerOf(active) === undefined && box?.contains(active) === true;
			if (active !== null && !keepsFocus && (component !== null || topModalOf(this.document.root) === undefined)) {
				clearActiveElement(this.document.root, true);
			}
			super.setFocus(component);
			this.focusedBox = keepsFocus ? box : undefined;
			this.giveInitialFocus();
		});
	}

	/**
	 * Focuses what has autoFocus in the element of the focused component, once for each element that the component shows,
	 * as soon as that is in the document, no modal dialog is open and it can take the focus. Returns whether it moved the
	 * focus. As in a browser, a refused focus is not remembered: it may come from what the last frame hid, so the next
	 * layout tries again.
	 */
	private giveInitialFocus(): boolean {
		const focused = super.getFocusedComponent();
		const box = focused === null ? undefined : this.bridge.elementOf(focused);
		if (!box?.isConnected) {
			this.focusedBox = undefined;
			return false;
		}
		if (box === this.focusedBox || topModalOf(this.document.root) !== undefined) return false;
		const initial = this.document.activeElement === null ? findInitialFocus(box, true) : undefined;
		if (initial && !canFocusElement(initial)) return false;
		this.focusedBox = box;
		if (!initial) return false;
		initial.focus();
		return true;
	}

	/** Runs a change of focus that this screen makes itself, so that neither side of it moves the focus in turn. */
	private whileSyncingFocus<Result>(run: () => Result): Result {
		this.syncingFocusDepth++;
		try {
			return run();
		} finally {
			this.syncingFocusDepth--;
		}
	}

	handleInput(data: string): void {
		if (this.stopped) return;
		if (this.dispatchKeyboardInput(data)) return;
		const focused = super.getFocusedComponent();
		if (!focused?.handleInput) return;
		if (isKeyRelease(data) && !focused.wantsKeyRelease) return;
		focused.handleInput(data);
		this.requestImmediateRender();
	}

	private handleDomFocusChange(active: Element | null): void {
		if (this.syncingFocusDepth > 0) return;
		this.whileSyncingFocus(() => {
			if (active !== null && this.searchBox && active === this.searchBox.input) {
				if (this.searchOverlay) this.searchOverlay.focus();
				else if (this.searchComponent) super.setFocus(this.searchComponent);
			} else if (active !== null) {
				const inMainTree = nearestTopLayerOf(active) === undefined;
				if (inMainTree) this.closeSearch();
				const owner = inMainTree ? this.bridge.focusableOwnerOf(active) : undefined;
				super.setFocus(owner ?? null);
				this.focusedBox = owner && this.bridge.elementOf(owner);
			}
		});
	}

	private captureLegacyFocus(): (() => void) | undefined {
		const focused = this.getFocusedComponent();
		if (!focused) return undefined;
		return () => this.whileSyncingFocus(() => super.setFocus(focused));
	}

	protected override isTranscriptInert(): boolean {
		return topModalOf(this.document.root) !== undefined;
	}

	protected override handlesSearchCloseInKeyboardPipeline(): boolean {
		return true;
	}

	protected override jumpsBetweenPrompts(): boolean {
		return false;
	}

	protected override shouldDeferViewportInput(): boolean {
		if (super.shouldDeferViewportInput()) return true;
		const active = this.document.activeElement;
		const topLayer = active !== null ? nearestTopLayerOf(active) : undefined;
		return topLayer !== undefined && !(topLayer instanceof SearchBoxElement);
	}

	/**
	 * The element that a key or a paste goes to. A component of elements that got the focus since the last frame has
	 * nothing in the document yet to focus, so that frame is drawn first, as focus() in a browser updates the layout.
	 */
	private domKeyboardTarget(): Element | undefined {
		const focused = super.getFocusedComponent();
		if (focused && isDomComponent(focused) && !this.focusedBox && this.contentChanged) this.renderNow();
		if (this.document.activeElement !== null) return this.document.activeElement;
		return topModalOf(this.document.root);
	}

	/** The field that a key or a paste goes into after its listeners, which may have moved the focus, as in a browser. */
	private focusedTextControl(): TextControl | undefined {
		const active = this.document.activeElement;
		return active instanceof TextControl ? active : undefined;
	}

	protected override dispatchKeyboardInput(raw: string): boolean {
		if (this.inDomPaste) {
			this.domPasteBuffer += raw;
			return this.flushDomPasteBuffer();
		}
		const initialTarget = this.domKeyboardTarget();
		if (raw.includes(BRACKETED_PASTE_START)) {
			const startIndex = raw.indexOf(BRACKETED_PASTE_START);
			if (startIndex > 0) this.handleInput(raw.slice(0, startIndex));
			this.inDomPaste = true;
			this.domPasteBuffer = raw.slice(startIndex + BRACKETED_PASTE_START.length);
			return this.flushDomPasteBuffer();
		}
		if (initialTarget !== undefined) {
			this.dispatchKeyboardTokens(raw);
			return true;
		}
		return this.dispatchUnfocusedKeys(raw);
	}

	/**
	 * Sends keys to the root while no element has the focus, and returns false for the focused component to get them all.
	 * Once a listener cancels one or moves the focus to an element, or one does something by default, the component gets
	 * those before it, and those after it go where the focus is then.
	 */
	private dispatchUnfocusedKeys(raw: string): boolean {
		const component = super.getFocusedComponent();
		const tokens = splitInputSequences(raw);
		for (const [index, token] of tokens.entries()) {
			if (isKeyRelease(token)) continue;
			const event = keydownEvent(token);
			this.noteKey(event);
			const proceeds = dispatchEvent(this.document.root, event);
			const target = this.domKeyboardTarget();
			if (proceeds && target === undefined && !this.runUnfocusedDefault(token)) continue;
			const before = tokens.slice(0, index).join("");
			if (before !== "") component?.handleInput?.(before);
			if (proceeds && target !== undefined) this.runDefaultAction(token, event);
			const after = tokens.slice(index + 1).join("");
			if (after !== "") this.handleInput(after);
			this.requestImmediateRender();
			return true;
		}
		return false;
	}

	/** Does what a key does in the document while no element has the focus; false leaves it to the focused component. */
	private runUnfocusedDefault(token: string): boolean {
		const focused = this.getFocusedComponent();
		const tab = tabDirection(token);
		if (tab !== undefined) return !focused?.handleInput && moveFocusByTab(this.document.root, tab === "backward");
		if (!matchesKey(token, "escape")) return false;
		// Escape closes a popover with closeOnEscape also while a component that is not made of elements has the focus.
		const legacyAutocompleteOpen =
			(focused as { isShowingAutocomplete?: () => boolean } | null)?.isShowingAutocomplete?.() === true;
		return !legacyAutocompleteOpen && !focused?.capturesViewportInput && this.closeTopmostEscapeLayer();
	}

	/** Does what a key does by default in the document, once its listeners had it and none cancelled it. */
	private runDefaultAction(token: string, event: TuiKeyboardEvent): void {
		const tab = tabDirection(token);
		if (tab !== undefined) moveFocusByTab(this.document.root, tab === "backward");
		else if (matchesKey(token, "escape")) this.runDefaultEscapeAction();
		else this.focusedTextControl()?.[handleKeySymbol](event);
	}

	private flushDomPasteBuffer(): boolean {
		const endIndex = this.domPasteBuffer.indexOf(BRACKETED_PASTE_END);
		if (endIndex === -1) return true;
		const rawPasted = this.domPasteBuffer.slice(0, endIndex);
		const remaining = this.domPasteBuffer.slice(endIndex + BRACKETED_PASTE_END.length);
		this.inDomPaste = false;
		this.domPasteBuffer = "";
		const target = this.domKeyboardTarget();
		const event = new TuiPasteEvent(cleanPastedText(rawPasted));
		if (dispatchEvent(target ?? this.document.root, event)) {
			const control = this.focusedTextControl();
			if (control) control[handlePasteSymbol](event.text);
			else if (target === undefined && this.domKeyboardTarget() === undefined) {
				super.getFocusedComponent()?.handleInput?.(BRACKETED_PASTE_START + rawPasted + BRACKETED_PASTE_END);
			}
		}
		this.requestImmediateRender();
		if (remaining.length > 0) this.handleInput(remaining);
		return true;
	}

	/** Gives keys, or one whole bracketed paste, to a field as if it had the focus, also while it is not on screen. */
	typeInto(control: TextControl, data: string): void {
		if (data.startsWith(BRACKETED_PASTE_START) && data.endsWith(BRACKETED_PASTE_END)) {
			const pasted = data.slice(BRACKETED_PASTE_START.length, -BRACKETED_PASTE_END.length);
			const event = new TuiPasteEvent(cleanPastedText(pasted));
			if (dispatchEvent(control, event)) control[handlePasteSymbol](event.text);
		} else {
			for (const token of splitInputSequences(data)) {
				if (isKeyRelease(token)) continue;
				const event = keydownEvent(token);
				if (dispatchEvent(control, event)) control[handleKeySymbol](event);
			}
		}
		this.requestRender();
	}

	private dispatchKeyboardTokens(chunk: string): void {
		for (const token of splitInputSequences(chunk)) {
			if (isKeyRelease(token)) continue;
			const target = this.domKeyboardTarget();
			if (target === undefined) {
				this.handleInput(token);
				continue;
			}
			const event = keydownEvent(token);
			this.noteKey(event);
			if (dispatchEvent(target, event)) this.runDefaultAction(token, event);
			this.requestImmediateRender();
		}
	}

	/** Has the focus show from this key on, unless Ctrl, Alt or Meta is held, whose keys do not count in Chrome either. */
	private noteKey({ ctrlKey, altKey, metaKey }: TuiKeyboardEvent): void {
		if (!ctrlKey && !altKey && !metaKey) setInputModality(this.document.root, "keyboard");
	}

	private runDefaultEscapeAction(): void {
		if (!this.cancelSelectionInDialog()) this.closeTopmostEscapeLayer();
	}

	/**
	 * Escape in a modal dialog first cancels what is selected in it, once nothing above the dialog takes the key. A
	 * selection anywhere else leaves the key alone.
	 */
	private cancelSelectionInDialog(): boolean {
		const dialog = topModalOf(this.document.root);
		if (!(dialog instanceof Dialog) || this.topmostEscapeLayer() !== dialog) return false;
		const selected = this.textSelection.range();
		if (selected && this.selectionModel.layerOf(selected) === dialog && this.hasActiveSelection()) {
			this.resetTextSelection();
			return true;
		}
		const control = this.focusedTextControl();
		return control !== undefined && dialog.contains(control) && control[collapseSelectionSymbol]();
	}

	private searchHasFocus(): boolean {
		return this.searchComponent !== undefined && super.getFocusedComponent() === this.searchComponent;
	}

	private topmostEscapeLayer(): Dialog | Popover | SearchBoxElement | undefined {
		const stack = topLayerOf(this.document.root);
		for (let index = stack.length - 1; index >= 0; index--) {
			const layer = stack[index]!;
			if (layer instanceof SearchBoxElement) {
				if (this.searchHasFocus()) return layer;
				continue;
			}
			if (layer instanceof Dialog || (layer instanceof Popover && layer.closeOnEscape)) return layer;
			if (topLayerHooksOf(layer).modal) return undefined;
		}
		return undefined;
	}

	private closeTopmostEscapeLayer(): boolean {
		const layer = this.topmostEscapeLayer();
		if (layer === undefined) return false;
		if (layer instanceof SearchBoxElement) this.closeSearch();
		else if (dispatchEvent(layer, new TuiCancelEvent("escape"))) layer.close();
		return true;
	}

	protected override handleDocumentPointer(event: TuiMouseEvent, hostBusy: boolean): PointerRoute {
		if (event.type === "click") return "host";
		const route = this.pointer.handle(
			{
				type: event.type,
				x: event.screenX,
				y: event.screenY + this.contentOffset,
				button: event.button,
				shift: event.shift,
				alt: event.alt,
				ctrl: event.ctrl,
				...(event.wheelDelta === undefined
					? {}
					: {
							wheelDelta: event.wheelDelta,
							hostScrolls: this.latchedScrollView(event.screenX, event.screenY, event.wheelDelta) !== undefined,
						}),
			},
			hostBusy,
		);
		if (
			route === "document" &&
			event.type === "press" &&
			event.button === "right" &&
			!event.shift &&
			!event.alt &&
			!event.ctrl &&
			!this.pointer.pressCancelled
		) {
			this.pasteOnRightClick();
		}
		return route;
	}

	/**
	 * @internal Whether a pointer event at the cell goes to a view of the document that can scroll sideways, and still
	 * has room in `direction` when given, rather than to what the host draws over the views there.
	 */
	override [canScrollSidewaysSymbol](x: number, y: number, direction?: -1 | 1): boolean {
		return this.pointer.canScrollSidewaysAt(x, y + this.contentOffset, direction);
	}

	/** @internal Sends a turn of the wheel `deltaX` columns sideways to the document, which scrolls what is under it. */
	override [scrollSidewaysSymbol](event: TuiMouseEvent, deltaX: number, hostBusy: boolean): PointerRoute {
		const { screenX: x, screenY, button, shift, alt, ctrl } = event;
		const y = screenY + this.contentOffset;
		return this.pointer.handle({ type: "wheel", x, y, button, shift, alt, ctrl, wheelDeltaX: deltaX }, hostBusy);
	}

	protected override afterPointerEvent(): void {
		this.syncPointerCursor();
	}

	protected override pointerLeftTerminal(): void {
		this.pointer.leave();
		if (this.emittedCursor !== undefined) {
			this.terminal.write(RESET_POINTER_CURSOR);
			this.emittedCursor = undefined;
		}
	}

	/**
	 * Runs `scroll`, which scrolls by a turn of the wheel at the cell, and extends a held selection to the text it moved
	 * under the pointer. A browser extends it at the next move of the pointer, which a terminal reports only once the
	 * pointer reaches another cell.
	 */
	protected override scrollUnderPointer(x: number, y: number, scroll: () => void): void {
		this.textSelection.extendAcrossScroll(x, y, scroll);
	}

	protected override movesEndPresses(): boolean {
		return true;
	}

	/** @internal Whether a listener cancelled the click the document sent for the release being handled. */
	override [clickCancelledSymbol](): boolean {
		return this.pointer.clickCancelled;
	}

	private coverAt(x: number, y: number): Element | undefined {
		if (this.hasOverlay()) return undefined;
		const bar = scrollbarAt(this.scrollbars, y, x);
		return bar && (this.bridge.elementOf(bar.view) ?? this.document.root);
	}

	private syncPointerCursor(): void {
		if (this.stopped || this.insideMultiplexer) return;
		const next = this.pointer.cursor({
			draggingSelection: this.textSelection.dragging,
			draggingScrollbar: this.draggingScrollbar,
			onLegacyScrollbar: (x, y) => scrollbarAt(this.scrollbars, y, x) !== undefined,
			legacyLinkAt: (element, x, y) => {
				const buffer = this.buffer;
				const screenY = y - this.contentOffset;
				if (buffer && screenY >= 0 && screenY < buffer.height && x >= 0 && x < buffer.width) {
					if ((buffer.hrefs[screenY * buffer.width + x] ?? "") !== "") return true;
				}
				const { lines, lineOffset } = (element as AnsiComponentElement)[renderedSymbol];
				const rect = element[placedRectSymbol]();
				const line = lines[lineOffset + (y - rect.y)];
				return line !== undefined && x >= rect.x && x < rect.x + rect.width && getOsc8LinkAtColumn(line, x - rect.x) !== undefined;
			},
			legacyTextAt: (element, x, y) => {
				if (!selectableWithin(element)) return false;
				const { lines, lineOffset } = (element as AnsiComponentElement)[renderedSymbol];
				const rect = element[placedRectSymbol]();
				const line = lines[lineOffset + (y - rect.y)];
				if (!line) return false;
				const lineWidth = visibleWidth(stripTerminalSequences(line).trimEnd());
				return x >= rect.x && x < rect.x + Math.min(rect.width, lineWidth);
			},
		});
		if (next === this.emittedCursor) return;
		if (next === undefined) {
			if (this.emittedCursor !== undefined) this.terminal.write(RESET_POINTER_CURSOR);
		} else {
			this.terminal.write(`\x1b]22;${next}\x1b\\`);
			this.cursorTouched = true;
		}
		this.emittedCursor = next;
	}

	protected override beforeTerminalStart(): void {
		super.beforeTerminalStart();
		this.running = true;
		startDocument(this.document);
	}

	protected override afterTerminalStart(): void {
		super.afterTerminalStart();
		this.queryDocumentColors();
		this.terminal.write(STATUS_QUERY);
	}

	protected override hideTerminalCursor(): void {
		super.hideTerminalCursor();
		this.presenter.forgetCursor();
	}

	protected override consumeTerminalReply(data: string): boolean {
		if (data !== STATUS_OK) return false;
		this.dsrSupported = true;
		if (this.repliesDue > 0 && --this.repliesDue === 0) {
			this.clearLostReplyTimer();
			this.releaseHeldFrame();
		}
		return true;
	}

	/**
	 * Writes a frame. Where the terminal answers, the next one waits until it has read this one, so that on a slow link
	 * one frame at most is on its way, and what shows next is the latest state rather than every state before it.
	 */
	private writeFrame(frame: string): void {
		if (!this.dsrSupported) {
			this.terminal.write(frame);
			return;
		}
		this.clearLostReplyTimer();
		this.terminal.write(frame + STATUS_QUERY);
		this.frameInFlight = true;
		this.repliesDue++;
		this.frameReplyTimer = setTimeout(() => this.releaseHeldFrame(), FRAME_REPLY_TIMEOUT_MS);
		this.frameReplyTimer.unref();
	}

	private clearLostReplyTimer(): void {
		clearTimeout(this.lostReplyTimer);
		this.lostReplyTimer = undefined;
	}

	private stopWaitingForReply(): void {
		clearTimeout(this.frameReplyTimer);
		this.frameReplyTimer = undefined;
		this.frameInFlight = false;
	}

	private releaseHeldFrame(): void {
		this.stopWaitingForReply();
		if (!this.frameHeld) {
			if (this.repliesDue > 0) {
				this.clearLostReplyTimer();
				this.lostReplyTimer = setTimeout(() => {
					this.lostReplyTimer = undefined;
					if (!this.frameInFlight) this.repliesDue = 0;
				}, FRAME_REPLY_TIMEOUT_MS * 4);
				this.lostReplyTimer.unref();
			}
			return;
		}
		this.frameHeld = false;
		this.requestImmediateViewRender();
	}

	protected override async copyTextToClipboard(text: string): Promise<boolean> {
		if (this.copySelection) return (await this.copySelection(text)) === true;
		this.terminal.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
		return true;
	}

	/** Asks the terminal for the colors that colors with an opacity are mixed with. */
	private queryDocumentColors(): void {
		const update = (colors: TerminalColors) => setTerminalColors(this.document, colors);
		void this.queryTerminalColors({ timeoutMs: TERMINAL_COLORS_TIMEOUT_MS, onLateReply: update }).then(update);
	}

	protected override beforeTerminalStop(options: TuiStopOptions): void {
		this.inDomPaste = false;
		this.domPasteBuffer = "";
		this.stopWaitingForReply();
		this.clearLostReplyTimer();
		this.repliesDue = 0;
		this.frameHeld = false;
		this.dsrSupported = false;
		if (this.cursorTouched) {
			this.terminal.write(EXIT_RESET_POINTER_CURSOR);
			this.emittedCursor = undefined;
			this.cursorTouched = false;
		}
		super.beforeTerminalStop(options);
		this.pointer.leave();
		this.bridge.detach(this.document);
		this.focusedBox = undefined;
		deliverResizeObservations(this.document.root, () => {});
		this.running = false;
		this.outputForFrame = undefined;
		stopDocument(this.document);
	}

	protected override getExitRestorePrefix(): string {
		const base = super.getExitRestorePrefix();
		if (!this.cursorTouched) return base;
		this.emittedCursor = undefined;
		this.cursorTouched = false;
		return `${EXIT_RESET_POINTER_CURSOR}${base}`;
	}

	protected override resetRenderState(): void {
		super.resetRenderState();
		this.presentedWidth = 0;
		this.presentedHeight = 0;
		this.images = [];
	}

	/** Runs the callbacks that are due and draws what they change, once the terminal can take a frame. */
	protected override drawAnimationFrame(): void {
		if (this.frameInFlight) this.frameHeld = true;
		else this.renderRequestedFrame();
	}

	protected override beforeRender(): void {
		// The timer of a frame may still be waiting behind the one that draws this.
		if (!this.frameInFlight) this.animationFrames.runDueFrame();
	}

	protected override doRender(): void {
		if (this.contentChanged) this.outputForFrame = undefined;
		this.whileLayingOut(() => super.doRender());
	}

	private whileLayingOut(run: () => void): void {
		const outer = this.layingOut;
		this.layingOut = true;
		try {
			run();
		} finally {
			this.layingOut = outer;
		}
	}

	/**
	 * Lays the document out between frames, for something that reads where an element is after a component changed. The
	 * components render for it as for a frame, and the next frame shows what they rendered unless they change again.
	 */
	private flushLayout(): void {
		if (!this.running || this.layingOut || !this.contentChanged) return;
		this.contentChanged = false;
		this.contentLayouts++;
		const root = this.projectedRoot(this.getLayoutRoot() ?? this.implicitScrollView);
		const { columns, rows } = this.terminal;
		this.whileLayingOut(() => {
			const frame = this.bridge.layout(this.document, root, Math.max(1, columns), Math.max(1, rows), undefined, false);
			this.outputForFrame = frame.renderCache;
		});
	}

	private projectedRoot(root: Component): Component | undefined {
		return this.getLayoutRoot() === undefined && this.children.length === 0 ? undefined : root;
	}

	protected override layoutFrame(
		root: Component,
		width: number,
		height: number,
		reusableOutput: LayoutRenderCache | undefined,
	): LayoutFrame {
		const output = this.outputForFrame ?? reusableOutput;
		this.outputForFrame = undefined;
		if (output === undefined) this.contentLayouts++;
		const projected = this.projectedRoot(root);
		const frame = this.bridge.layout(this.document, projected, width, height, output);
		this.inLayoutPass = true;
		const focusMoved = this.whileSyncingFocus(() => this.giveInitialFocus());
		this.inLayoutPass = false;
		if (!focusMoved || !this.document.root[layoutSymbol].dirty) return frame;
		return this.bridge.layout(this.document, projected, width, height, frame.renderCache);
	}

	/** @internal Searches the text of the elements in the primary scroll view, rather than lines rendered for it. */
	override [createSearchIndexSymbol](): SearchIndex {
		return new ElementSearchIndex(this.document, () => this.contentLayouts);
	}

	protected override updateSearchQuery(query: string): void {
		if (this.searchBox && this.searchBox.input.value !== query) {
			this.searchBox.setQuery(query);
		}
		super.updateSearchQuery(query);
	}

	/**
	 * @internal Shows the search box in the document's top layer using a native DOM Input while keeping its entry in
	 * the legacy overlay stack so legacy overlay focus handoffs stay coordinated.
	 */
	override [showSearchBoxSymbol](component: AltScreenSearchComponent, actions: SearchBoxActions): SearchBox {
		const box = new SearchBoxElement(
			component,
			(query) => {
				component.setQuery(query);
				this.updateSearchQuery(query);
			},
			(event, part) => this.pressSearchBox(actions, event, part),
		);
		const originalHandleInput = component.handleInput.bind(component);
		component.handleInput = (data: string): void => {
			if (this.searchBox === box) {
				if (!isFocusedElement(box.input)) box.focusInput();
				if (this.dispatchKeyboardInput(data)) return;
			}
			originalHandleInput(data);
		};
		component.rendersBox = false;
		this.searchBox = box;
		this.searchComponent = component;
		const overlay = this.whileSyncingFocus(() => {
			box.show(this.document);
			return super[showSearchBoxSymbol](component, actions);
		});
		this.searchOverlay = overlay;
		return {
			focus: () => {
				box.focusInput();
			},
			setQuery: (query) => {
				box.setQuery(query);
			},
			isFocused: () => isFocusedElement(box.input),
			hide: () => {
				component.handleInput = originalHandleInput;
				if (this.searchBox === box) {
					this.searchBox = undefined;
					this.searchComponent = undefined;
					this.searchOverlay = undefined;
				}
				this.whileSyncingFocus(() => overlay?.hide());
				box.hide();
			},
			getBounds: () => undefined,
			update: () => box.update(Math.max(1, this.terminal.columns)),
		};
	}

	/**
	 * Does what a primary-button press on the search box overlay of TuiAltScreen does: the buttons go to the next or
	 * previous match without blurring the query input, and pressing anywhere else on the box ends any transcript selection.
	 */
	private pressSearchBox(actions: SearchBoxActions, event: TuiPointerEvent, part: SearchBoxPart): void {
		if (event.button !== "left") return;
		if (part === "previous" || part === "next") {
			event.preventDefault();
			actions.navigate(part === "previous" ? -1 : 1);
			return;
		}
		actions.clearSelection();
		this.requestRender();
	}

	protected override drawFrame(frame: ScreenFrame): void {
		if (this.frameInFlight) {
			this.frameHeld = true;
			return;
		}
		const { width, height, contentOffset } = frame;
		const fullRedraw =
			width !== this.presentedWidth ||
			height !== this.presentedHeight ||
			this.sawWidthResize ||
			this.sawHeightResize;
		if (fullRedraw) this.fullRedrawCount += 1;
		if (width !== this.presentedWidth) this.contentRows = new FrameCache((line) => parseAnsiLine(line, width));
		const buffer = this.nextBuffer(width, height);
		const search = this[openedSearchSymbol]();
		const index = search?.index;
		const highlights =
			search && index instanceof ElementSearchIndex ? index.highlights(search.matches, search.current) : undefined;
		const selected = this.textSelection.range();
		buffer.recordsPainters = selected !== undefined || (highlights?.size ?? 0) > 0;
		const scrollbars = collectScrollbars(frame.layout.root, height, []);
		const contentImages: ImagePlacement[] = [];

		for (let row = 0; row < height; row++) {
			let line = frame.content[row] ?? "";
			if (isImageLine(line)) {
				const placed = placeImageLine(line, row - contentOffset, 0, width);
				if (row >= contentOffset) contentImages.push(...placed.images);
				line = placed.text;
			}
			if (line.length === 0) continue;
			const cells = this.contentRows.get(line);
			buffer.writeLine(cells, 0, row, 0, width);
			if (cells.chars[width] === CONTINUATION && !scrollbarAt(scrollbars, row, width - 1)) {
				unstyleCutGrapheme(buffer, cells, row);
			}
		}
		const treeImages: ImagePlacement[] = [];
		const documentCursor = paintTree(this.document, buffer, treeImages);
		for (const image of treeImages) {
			if (image.row < contentOffset) continue;
			const { covers } = image;
			const row = image.row - contentOffset;
			contentImages.push({ ...image, row, covers: { ...covers, y: covers.y - contentOffset } });
		}
		setHighlights(this.document, highlights);
		paintHighlights(this.document, buffer);
		for (const paint of scrollbars) this.paintScrollbar(buffer, paint, frame.content);

		buffer.moveRowsUp(contentOffset);
		const selectedLayer = selected && this.selectionModel.layerOf(selected);
		if (selected && !selectedLayer) this.selectionModel.highlight(selected, buffer, contentOffset);
		const layers: FrameLayer[] = [{ images: contentImages, boxes: [] }];
		const screen = { x: 0, y: 0, width, height };
		const popovers = topLayerRects(this.document, contentOffset).map(({ rect, modal }) => (modal ? screen : rect));
		const topLayerCursor = paintTopLayer(this.document, buffer, contentOffset, layers, (element) => {
			if (selected && element === selectedLayer) this.selectionModel.highlight(selected, buffer, contentOffset);
		});
		buffer.forgetPainters();
		const images = uncoveredImages(layers);

		let cursor: { row: number; col: number } | null;
		if (topLayerCursor !== null) {
			cursor = topLayerCursor;
		} else {
			const shiftedDocumentCursor =
				documentCursor && documentCursor.row >= contentOffset
					? { row: documentCursor.row - contentOffset, col: documentCursor.col }
					: null;
			const underneath =
				shiftedDocumentCursor !== null && frame.overlays.length === 0
					? shiftedDocumentCursor
					: (this.findCursor(frame, scrollbars) ?? shiftedDocumentCursor);
			cursor = underneath && !covers(popovers, underneath) ? underneath : null;
		}
		const imageFrame = this.imageFrame(
			images.map(({ sequence }) => sequence),
			fullRedraw,
			this.imagesNeedRedraw(images, buffer),
		);
		const output = this.presenter.present(buffer, {
			fullRedraw,
			rewriteRows: imageFrame.rewriteRows,
			before: imageFrame.before,
			images: imageFrame.rewriteRows
				? images.map(({ row, column }, index) => ({ row, column, sequence: imageFrame.lines[index]! }))
				: [],
			imagesLast: imageFrame.drawImagesLast,
			cursor,
			showHardwareCursor: this.getShowHardwareCursor(),
		});
		if (output !== "") this.writeFrame(output);
		this.forgetResizes();
		this.presentedWidth = width;
		this.presentedHeight = height;
		this.images = images;
		this.contentOffset = contentOffset;
		this.scrollbars = scrollbars;
		this.contentRows.endFrame();
		this.scrollbarGlyphs.endFrame();
		endDocumentFrame(this.document);
		this.pointer.afterFrame();
		this.syncPointerCursor();
	}

	private imagesNeedRedraw(images: readonly ImagePlacement[], buffer: CellBuffer): boolean {
		const previous = this.images;
		const moved =
			images.length !== previous.length ||
			images.some(
				(image, index) =>
					image.row !== previous[index]!.row ||
					image.column !== previous[index]!.column ||
					image.sequence !== previous[index]!.sequence,
			);
		if (moved) return true;
		const previousBuffer = this.previousBuffer;
		if (previousBuffer?.width !== buffer.width || previousBuffer.height !== buffer.height) return true;
		const rowChanged = (row: number): boolean =>
			row >= 0 && row < buffer.height && !rowsEqual(previousBuffer, buffer, row);
		return images.some(({ row, covers }) => {
			if (this.imageProtocol !== "kitty") return rowChanged(row);
			// Some terminals keep a Kitty image in the cells it covers, and writing such a row erases that part of it.
			for (let covered = covers.y; covered < covers.y + covers.height; covered++) {
				if (rowChanged(covered)) return true;
			}
			return false;
		});
	}

	private nextBuffer(width: number, height: number): CellBuffer {
		const reusable = this.previousBuffer;
		const buffer = reusable?.width === width && reusable.height === height ? reusable : new CellBuffer(width, height);
		if (buffer === reusable) buffer.clear();
		this.previousBuffer = this.buffer;
		this.buffer = buffer;
		return buffer;
	}

	private paintScrollbar(buffer: CellBuffer, paint: ScrollbarPaint, content: readonly string[]): void {
		for (let row = paint.firstRow; row < paint.endRow; row++) {
			if (isImageLine(content[row] ?? "")) continue;
			const { start, end } = graphemeCells(buffer, row, paint.column);
			const base = row * buffer.width;
			const bg = paint.preserveBackground ? buffer.bg[base + start]! : 0;
			for (let index = base + start; index < base + end; index++) {
				buffer.chars[index] = SPACE;
				buffer.fg[index] = 0;
				buffer.bg[index] = bg;
				buffer.attrs[index] = 0;
				buffer.links[index] = "";
				buffer.hrefs[index] = "";
			}
			const glyph = this.scrollbarGlyphs.get(scrollbarGlyph(paint, row));
			const cell = base + paint.column;
			buffer.chars[cell] = glyph.char;
			glyph.style.restyle(buffer, cell);
		}
	}

	private findCursor(
		frame: ScreenFrame,
		scrollbars: readonly ScrollbarPaint[],
	): { row: number; col: number } | null {
		const { content } = frame;
		const markerRows = new Set<number>();
		content.forEach((line, row) => {
			if (line.includes(CURSOR_MARKER)) markerRows.add(row);
		});
		if (markerRows.size === 0) return null;
		const rows = content.map((line, row) =>
			markerRows.has(row) ? withScrollbars(line, row, scrollbars, frame.width) : "",
		);
		return this.extractCursorPosition(this.composeScreen(frame, rows), frame.height);
	}
}

/** Which way a key moves the focus, for Tab and Shift+Tab. */
function tabDirection(key: string): "forward" | "backward" | undefined {
	if (matchesKey(key, "tab")) return "forward";
	return matchesKey(key, "shift+tab") ? "backward" : undefined;
}

function cleanPastedText(rawPasted: string): string {
	return decodePastedControlKeys(rawPasted).replace(TMUX_PASTED_NEWLINE_RE, "\n").replace(/\r\n?/g, "\n");
}

function keydownEvent(key: string): TuiKeyboardEvent {
	const info = describeKeyEvent(key);
	return new TuiKeyboardEvent("keydown", {
		key: info.key,
		sequence: key,
		repeat: info.repeat,
		shiftKey: info.shiftKey,
		altKey: info.altKey,
		ctrlKey: info.ctrlKey,
		metaKey: info.metaKey,
	});
}

function parseScrollbarGlyph(glyph: string): ScrollbarGlyph {
	return { char: parseAnsiLine(glyph).chars[0] ?? SPACE, style: new StyleCodes(leadingCodes(glyph)) };
}

function leadingCodes(text: string): string {
	let end = 0;
	for (let length = ansiCodeLength(text, 0); length > 0; length = ansiCodeLength(text, end)) end += length;
	return text.slice(0, end);
}

function unstyleCutGrapheme(buffer: CellBuffer, cells: ParsedLine, row: number): void {
	const base = row * buffer.width;
	let column = buffer.width - 1;
	while (column > 0 && cells.chars[column] === CONTINUATION) column--;
	for (let index = base + column; index < base + buffer.width; index++) {
		buffer.fg[index] = 0;
		buffer.bg[index] = 0;
		buffer.attrs[index] = 0;
		buffer.links[index] = "";
		buffer.hrefs[index] = "";
	}
}

function collectScrollbars(box: LayoutBox, height: number, paints: DrawnScrollbar[]): DrawnScrollbar[] {
	for (const child of box.children) collectScrollbars(child, height, paints);
	const view = box.scrollView;
	const paint = view ? getScrollbarPaint(box, height) : undefined;
	if (view && paint && paint.firstRow < paint.endRow) paints.push({ ...paint, view });
	return paints;
}

function scrollbarAt<T extends ScrollbarPaint>(scrollbars: readonly T[], row: number, column: number): T | undefined {
	return scrollbars.find((paint) => paint.column === column && row >= paint.firstRow && row < paint.endRow);
}

function withScrollbars(line: string, row: number, scrollbars: readonly ScrollbarPaint[], width: number): string {
	let result = line;
	for (const paint of scrollbars) {
		if (row >= paint.firstRow && row < paint.endRow) result = paintScrollbarCell(paint, result, row, width);
	}
	return result;
}

function covers(rects: readonly Rect[], { row, col }: { readonly row: number; readonly col: number }): boolean {
	return rects.some(({ x, y, width, height }) => col >= x && col < x + width && row >= y && row < y + height);
}

function graphemeCells(buffer: CellBuffer, row: number, column: number): { start: number; end: number } {
	const base = row * buffer.width;
	let start = column;
	while (start > 0 && buffer.chars[base + start] === CONTINUATION) start--;
	let end = start + 1;
	while (end < buffer.width && buffer.chars[base + end] === CONTINUATION) end++;
	return { start, end };
}

function rowsEqual(a: CellBuffer, b: CellBuffer, row: number): boolean {
	const start = row * a.width;
	for (let index = start; index < start + a.width; index++) {
		if (
			a.chars[index] !== b.chars[index] ||
			a.fg[index] !== b.fg[index] ||
			a.bg[index] !== b.bg[index] ||
			a.attrs[index] !== b.attrs[index] ||
			a.links[index] !== b.links[index]
		) {
			return false;
		}
	}
	return true;
}
