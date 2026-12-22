import type { AltScreenSearchComponent } from "./alt-screen-search.ts";
import { type SelectionScrollView, TextSelection } from "./alt-screen-selection.ts";
import type { TerminalColorMode } from "./colors.ts";
import type { ScrollView } from "./components/scroll-view.ts";
import { applyEscapeCodes, type ParsedLine, type Pen, parseAnsiLine } from "./dom/ansi-line.ts";
import { spansFromAnsi } from "./dom/ansi-style.ts";
import { CellBuffer, CONTINUATION, SPACE } from "./dom/cell-buffer.ts";
import { type StyleColor, themeColor, withAlpha } from "./dom/color.ts";
import { Dialog } from "./dom/dialog.ts";
import {
	endDocumentFrame,
	paddingBox,
	paintTopLayer,
	paintTree,
	selectionEndpointsSymbol,
	setTerminalColors,
	TuiDocument,
	topLayerRects,
} from "./dom/document.ts";
import {
	canFocusElement,
	clearActiveElement,
	type CursorStyle,
	dispatchEvent,
	type Element,
	EMPTY_RECT,
	findInitialFocus,
	hooksSymbol,
	insetsOf,
	layoutSymbol,
	nearestTopLayerOf,
	type Rect,
	ScrollView as DomScrollView,
	scrollbarRows,
	scrollByRowsSymbol,
	scrollControlSymbol,
	scrollMetricsSymbol,
	type TopLayerHooks,
	topLayerOf,
	topModalOf,
} from "./dom/element.ts";
import { TuiCancelEvent, TuiKeyboardEvent, TuiPasteEvent, type TuiPointerEvent } from "./dom/events.ts";
import { FramePresenter } from "./dom/frame-presenter.ts";
import { paintHighlights, setHighlights } from "./dom/highlight.ts";
import { type FrameLayer, type ImagePlacement, placeImageLine, uncoveredImages } from "./dom/image-placement.ts";
import { contentFrame, intersect, layoutDocument } from "./dom/layout.ts";
import { LegacyComponentBridge, scrollViewComponentOf } from "./dom/legacy-bridge.ts";
import { DocumentPointer, type PointerRoute } from "./dom/pointer.ts";
import { Popover } from "./dom/popover.ts";
import { scrollbarGeometry } from "./dom/scrollbar.ts";
import { type ElementPoint, ElementSelectionModel, elementOf, placementIn } from "./dom/selection.ts";
import { TextBlock } from "./dom/text.ts";
import { collapseSelectionSymbol, handleKeySymbol, handlePasteSymbol, TextControl } from "./dom/text-control.ts";
import { describeKeyEvent, isKeyRelease, matchesKey, normalizeCapsLockedCtrl } from "./keys.ts";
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
import { getTerminalColorMode, isImageLine, supportsPointerCursorShape } from "./terminal-image.ts";
import type { Terminal } from "./terminal.ts";
import { type Component, CURSOR_MARKER, type ScreenPatch, type TuiMouseEvent, type TuiStopOptions } from "./tui.ts";
import {
	AltScreenTuiBase,
	canScrollSidewaysSymbol,
	clickCancelledSymbol,
	createSearchIndexSymbol,
	openedSearchSymbol,
	type PrimaryScroller,
	primaryScrollerSymbol,
	type ScreenFrame,
	scrollSidewaysSymbol,
	type SearchBox,
	type SearchBoxActions,
	type SearchIndex,
	selectionAutoScrollBoundsSymbol,
	selectionAutoScrollStepSymbol,
	showSearchBoxSymbol,
	type TuiAltScreenOptions,
} from "./tui-alt-screen.ts";
import { ElementSearchIndex, SearchBoxElement, type SearchBoxPart } from "./tui-dom-search.ts";
import { ansiCodeLength, truncateToWidth, visibleWidth } from "./utils.ts";

export interface TuiDomScreenOptions
	extends Pick<
		TuiAltScreenOptions,
		| "openUrl"
		| "refocusMouseGuardMs"
		| "copyOnSelect"
		| "wheelScrollLines"
		| "onRightClickPaste"
		| "scrollToEndIndicator"
		| "copySelection"
	> {
	/** The colors the terminal shows, which colors are written down to. Defaults to what the environment reports. */
	colorMode?: TerminalColorMode;
}

/** How long a terminal has to report its colors before frames are painted without the ones it has not reported. */
const TERMINAL_COLORS_TIMEOUT_MS = 1000;
const DEFAULT_FLASH_DURATION_MS = 1000;
const JUMP_INDICATOR_HOVER_BG = withAlpha(themeColor("text"), 0.08);
const JUMP_INDICATOR_PRESS_BG = withAlpha(themeColor("text"), 0.14);
const BRACKETED_PASTE_START = "\x1b[200~";
const BRACKETED_PASTE_END = "\x1b[201~";
const RESET_POINTER_CURSOR = "\x1b]22;\x07";
const TMUX_PASTED_NEWLINE_RE = /\x1b\[(?:13(?:;1)?(?::1)?u|27;1;13~)/g;

/** A top-layer Popover pinned to a screen row even when a tall legacy overlay shifts contentOffset. */
class ScreenRowPopover extends Popover {
	rowOffset = 0;

	constructor() {
		super();
		const base = this[hooksSymbol];
		Object.defineProperty(this, hooksSymbol, {
			value: {
				...base,
				ignoresPointer: true,
				placeInTopLayer: (columns: number, rows: number) => {
					const rect = base.placeInTopLayer(columns, rows);
					return rect && this.rowOffset !== 0 ? { ...rect, y: rect.y + this.rowOffset } : rect;
				},
			},
		});
	}
}

interface DomFlashEntry {
	readonly id: number;
	readonly message: string;
	readonly timer: NodeJS.Timeout;
	readonly popover: ScreenRowPopover;
	readonly block: TextBlock;
	renderedLine: string;
}

interface DomJumpIndicator {
	readonly popover: Popover;
	readonly block: TextBlock;
	renderedText: string;
	hovered: boolean;
	pressed: boolean;
}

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

/** What a frame drew over the elements of the document that takes the pointer there in their place. */
interface DrawnCovers {
	/** The legacy showOverlay patches, in the rows of the screen. */
	readonly overlays: readonly ScreenPatch[];
	readonly scrollbars: readonly DrawnScrollbar[];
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
 * The component tree the TUI holds is projected onto elements of the document, while selection, transcript search, the
 * jump-to-end indicator, and transient flash messages run directly as elements of the document and its top layer. Each
 * frame paints the rows of legacy components, the document's elements and search highlights, scroll bars and page
 * selection, any legacy showOverlay patches, and finally the document's top layer (with the jump-to-end indicator at
 * the bottom of the stack, dialogs and popovers above it, dialog text selection over its dialog, and transient flashes
 * at the top). Pointer events hit the top layer first, then legacy covers, then the rest of the document.
 */
export class TuiDomScreen extends AltScreenTuiBase {
	readonly document: TuiDocument;
	private readonly presenter: FramePresenter;
	private readonly bridge = new LegacyComponentBridge({ requestViewRender: () => this.requestViewRender() });
	private readonly domScrollToEndIndicator: (() => string) | undefined;
	private readonly domFlashEntries: DomFlashEntry[] = [];
	private nextDomFlashId = 0;
	private jumpIndicator: DomJumpIndicator | undefined;
	private syncedChromeContentOffset = 0;
	private buffer: CellBuffer | undefined;
	private previousBuffer: CellBuffer | undefined;
	private presentedWidth = 0;
	private presentedHeight = 0;
	private contentRows = new FrameCache(parseAnsiLine);
	private readonly patchLines = new FrameCache(parseWithPaddingCell);
	private readonly scrollbarGlyphs = new FrameCache(parseScrollbarGlyph);
	private images: readonly ImagePlacement[] = [];
	private contentOffset = 0;
	private covers: DrawnCovers = { overlays: [], scrollbars: [] };
	/** Counts the layouts that read the content anew, rather than the output of the frame before. */
	private contentLayouts = 0;
	private searchBox: SearchBoxElement | undefined;
	private searchComponent: AltScreenSearchComponent | undefined;
	private searchOverlay: SearchBox | undefined;
	private pendingAutoFocus: Component | undefined;
	private inLayoutPass = false;
	private syncingFocusDepth = 0;
	private inDomPaste = false;
	private domPasteBuffer = "";
	private sentCursorShape: CursorStyle = "default";
	private readonly selectionModel: ElementSelectionModel;
	private readonly pointer: DocumentPointer;
	protected override readonly textSelection: TextSelection<ElementPoint>;

	constructor(terminal: Terminal, options: TuiDomScreenOptions = {}) {
		const { scrollToEndIndicator, ...baseOptions } = options;
		super(terminal, undefined, undefined, baseOptions);
		this.domScrollToEndIndicator = scrollToEndIndicator;
		const colorMode = options.colorMode ?? getTerminalColorMode();
		this.presenter = new FramePresenter(colorMode);
		this.document = new TuiDocument({
			requestRender: () => {
				if (!this.inLayoutPass) this.requestRender();
			},
			requestViewRender: () => {
				if (!this.inLayoutPass) this.requestViewRender();
			},
			colorMode,
			showHardwareCursor: () => this.getShowHardwareCursor(),
			onDomFocusChange: (active) => this.handleDomFocusChange(active),
			captureLegacyFocus: () => this.captureLegacyFocus(),
			clearPageSelection: () => this.clearTextSelection(),
			copyToClipboard: (text) => {
				void this.copyTextToClipboard(text);
			},
			copyOnSelect: () => this.getCopyOnSelect(),
		});
		this.onTerminalColorSchemeChange(() => this.queryDocumentColors());
		this.selectionModel = new ElementSelectionModel(this.document, () => this.buffer);
		this.textSelection = new TextSelection(this.selectionModel);
		this.document[selectionEndpointsSymbol] = () => {
			const endpoints = this.textSelection.endpoints();
			return endpoints ? [elementOf(endpoints[0]), elementOf(endpoints[1])] : undefined;
		};
		this.pointer = new DocumentPointer(this.document, (x, y) => this.coverAt(x, y));
	}

	/**
	 * The element that shows a component of the layout in the last frame, so that elements of the document, such as a
	 * Popover, can be placed against components that are not elements yet.
	 */
	elementOf(component: Component): Element | undefined {
		return this.bridge.elementOf(component);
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
			this.pendingAutoFocus = undefined;
			this.syncingFocusDepth++;
			try {
				super.setFocus(component);
			} finally {
				this.syncingFocusDepth--;
			}
			this.searchBox?.focusInput();
			return;
		}
		this.syncingFocusDepth++;
		try {
			if (component !== null) {
				for (const element of topLayerOf(this.document.root).toReversed()) {
					if (element instanceof Dialog) element.close();
				}
			}
			const active = this.document.activeElement;
			const box = component !== null ? this.bridge.elementOf(component) : undefined;
			const keepsActive =
				active !== null &&
				component !== null &&
				nearestTopLayerOf(active) === undefined &&
				box !== undefined &&
				box.contains(active);
			if (
				!keepsActive &&
				active !== null &&
				(component !== null || topModalOf(this.document.root) === undefined)
			) {
				clearActiveElement(this.document.root, true);
			}
			super.setFocus(component);
			if (component === null || keepsActive) {
				this.pendingAutoFocus = undefined;
			} else if (box?.isConnected && topModalOf(this.document.root) === undefined) {
				this.pendingAutoFocus = undefined;
				const initial = findInitialFocus(box, true);
				if (initial && canFocusElement(initial)) initial.focus();
			} else {
				this.pendingAutoFocus = component;
			}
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
		this.syncingFocusDepth++;
		try {
			if (active !== null && this.searchBox && active === this.searchBox.input) {
				if (this.searchOverlay) this.searchOverlay.focus();
				else if (this.searchComponent) super.setFocus(this.searchComponent);
			} else if (active !== null) {
				this.pendingAutoFocus = undefined;
				const inMainTree = nearestTopLayerOf(active) === undefined;
				if (inMainTree) {
					this.closeSearch();
				}
				super.setFocus(inMainTree ? (this.bridge.focusableOwnerOf(active) ?? null) : null);
			}
		} finally {
			this.syncingFocusDepth--;
		}
	}

	private captureLegacyFocus(): (() => void) | undefined {
		const focused = this.getFocusedComponent();
		if (!focused) return undefined;
		return () => {
			this.syncingFocusDepth++;
			try {
				super.setFocus(focused);
			} finally {
				this.syncingFocusDepth--;
			}
		};
	}

	protected override isTranscriptInert(): boolean {
		return topModalOf(this.document.root) !== undefined;
	}

	protected override handlesSearchCloseInKeyboardPipeline(): boolean {
		return true;
	}

	protected override shouldDeferViewportInput(): boolean {
		if (super.shouldDeferViewportInput()) return true;
		const active = this.document.activeElement;
		const topLayer = active !== null ? nearestTopLayerOf(active) : undefined;
		return topLayer !== undefined && !(topLayer instanceof SearchBoxElement);
	}

	private domKeyboardTarget(): Element | undefined {
		if (this.document.activeElement !== null) return this.document.activeElement;
		return topModalOf(this.document.root);
	}

	protected override dispatchKeyboardInput(raw: string): boolean {
		if (this.inDomPaste) {
			this.domPasteBuffer += raw;
			return this.flushDomPasteBuffer();
		}
		const normalized = normalizeCapsLockedCtrl(raw);
		if (matchesKey(normalized, "escape") && !isKeyRelease(normalized) && this.pointer.cancelCapture()) {
			this.syncPointerCursor();
			this.requestImmediateRender();
			return true;
		}
		const initialTarget = this.domKeyboardTarget();
		if (initialTarget !== undefined && raw.includes(BRACKETED_PASTE_START)) {
			const startIndex = raw.indexOf(BRACKETED_PASTE_START);
			if (startIndex > 0) {
				this.dispatchKeyboardTokens(raw.slice(0, startIndex));
			}
			this.inDomPaste = true;
			this.domPasteBuffer = raw.slice(startIndex + BRACKETED_PASTE_START.length);
			return this.flushDomPasteBuffer();
		}
		if (initialTarget !== undefined) {
			this.dispatchKeyboardTokens(raw);
			return true;
		}

		// Even when focus is still on an unmigrated legacy component, handle non-modal Escape priority
		// (clearing active page selection or closing search / closeOnEscape popovers) when autocomplete is closed.
		if (matchesKey(normalized, "escape") && !isKeyRelease(normalized)) {
			const focused = this.getFocusedComponent();
			const legacyAutocompleteOpen =
				(focused as { isShowingAutocomplete?: () => boolean } | null)?.isShowingAutocomplete?.() === true;
			const legacyOverlayFocused =
				this.isOverlayFocused() && (this.searchComponent === undefined || focused !== this.searchComponent);
			if (!legacyAutocompleteOpen && !legacyOverlayFocused && !focused?.capturesViewportInput) {
				if (this.hasActiveSelection()) {
					this.resetTextSelection();
					this.requestImmediateRender();
					return true;
				}
				if (this.closeTopmostEscapeLayer()) {
					this.requestImmediateRender();
					return true;
				}
			}
		}
		return false;
	}

	private flushDomPasteBuffer(): boolean {
		const endIndex = this.domPasteBuffer.indexOf(BRACKETED_PASTE_END);
		if (endIndex === -1) return true;
		const rawPasted = this.domPasteBuffer.slice(0, endIndex);
		const remaining = this.domPasteBuffer.slice(endIndex + BRACKETED_PASTE_END.length);
		this.inDomPaste = false;
		this.domPasteBuffer = "";
		const pastedText = rawPasted.replace(TMUX_PASTED_NEWLINE_RE, "\n").replace(/\r\n?/g, "\n");
		const target = this.domKeyboardTarget();
		if (target !== undefined) {
			const event = new TuiPasteEvent(pastedText);
			if (dispatchEvent(target, event, true) && target instanceof TextControl) {
				target[handlePasteSymbol](event.text);
			}
			this.requestImmediateRender();
		}
		if (remaining.length > 0) {
			this.dispatchKeyboardInput(remaining);
		}
		return true;
	}

	private dispatchKeyboardTokens(chunk: string): void {
		let handledAny = false;
		for (const rawToken of splitInputSequences(chunk)) {
			const token = normalizeCapsLockedCtrl(rawToken);
			if (isKeyRelease(token)) continue;
			if (matchesKey(token, "escape") && this.pointer.cancelCapture()) {
				this.syncPointerCursor();
				handledAny = true;
				continue;
			}
			if (
				matchesKey(token, "escape") &&
				(this.getFocusedComponent() as { isShowingAutocomplete?: () => boolean } | null)?.isShowingAutocomplete?.() !==
					true &&
				this.hasActiveSelection()
			) {
				this.resetTextSelection();
				handledAny = true;
				continue;
			}
			const target = this.domKeyboardTarget();
			if (target === undefined) {
				const legacy = super.getFocusedComponent();
				if (legacy?.handleInput && (!isKeyRelease(rawToken) || legacy.wantsKeyRelease)) {
					legacy.handleInput(rawToken);
					handledAny = true;
				}
				continue;
			}
			handledAny = true;
			const info = describeKeyEvent(token);
			const event = new TuiKeyboardEvent("keydown", {
				key: info.key,
				sequence: token,
				repeat: info.repeat,
				shiftKey: info.shiftKey,
				altKey: info.altKey,
				ctrlKey: info.ctrlKey,
				metaKey: info.metaKey,
			});
			if (!dispatchEvent(target, event, true)) continue;
			if (matchesKey(token, "escape")) {
				this.runDefaultEscapeAction(target);
			} else if (target instanceof TextControl) {
				target[handleKeySymbol](event);
			}
		}
		if (handledAny) this.requestImmediateRender();
	}

	private runDefaultEscapeAction(target: Element): void {
		if (this.hasActiveSelection()) {
			this.resetTextSelection();
			return;
		}
		if (target instanceof TextControl && target[collapseSelectionSymbol]()) {
			return;
		}
		this.closeTopmostEscapeLayer();
	}

	private closeTopmostEscapeLayer(): boolean {
		const stack = topLayerOf(this.document.root);
		for (let index = stack.length - 1; index >= 0; index--) {
			const layer = stack[index]!;
			const isModal = (layer[hooksSymbol] as TopLayerHooks | undefined)?.modal === true;
			if (layer instanceof SearchBoxElement) {
				this.closeSearch();
				return true;
			}
			if (layer instanceof Popover && layer.open && layer.closeOnEscape) {
				if (dispatchEvent(layer, new TuiCancelEvent("escape"), false)) {
					layer.close();
				}
				return true;
			}
			if (layer instanceof Dialog && layer.open) {
				if (layer.closeOnEscape && dispatchEvent(layer, new TuiCancelEvent("escape"), false)) {
					layer.close();
				}
				return true;
			}
			if (isModal) return false;
		}
		return false;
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
				...(event.wheelDelta === undefined ? {} : { wheelDelta: event.wheelDelta }),
			},
			hostBusy,
		);
		if (this.pointer.hasActiveCapture && this.textSelection.pressing) {
			this.clearTextSelection();
		}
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
		this.syncPointerCursor();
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
		const route = this.pointer.handle({ type: "wheel", x, y, button, shift, alt, ctrl, wheelDeltaX: deltaX }, hostBusy);
		this.syncPointerCursor();
		return route;
	}

	protected override pointerLeftTerminal(): void {
		this.pointer.leave();
		this.resetPointerCursor();
	}

	/** @internal Whether a listener cancelled the click the document sent for the release being handled. */
	override [clickCancelledSymbol](): boolean {
		return this.pointer.clickCancelled;
	}

	override flash(message: string, durationMs = DEFAULT_FLASH_DURATION_MS): void {
		const id = this.nextDomFlashId++;
		const popover = new ScreenRowPopover();
		popover.closeOnEscape = false;
		popover.closeOnOutsideClick = false;
		Object.assign(popover.style, { top: 0, right: 0, height: 1, userSelect: "none" });
		const block = new TextBlock("");
		block.style.textWrap = "nowrap";
		popover.append(block);
		const timer = setTimeout(
			() => {
				const index = this.domFlashEntries.findIndex((entry) => entry.id === id);
				if (index === -1) return;
				const [removed] = this.domFlashEntries.splice(index, 1);
				removed?.popover.close();
				removed?.popover.remove();
				if (!this.stopped) this.requestRender();
			},
			Math.max(0, durationMs),
		);
		timer.unref();
		this.domFlashEntries.push({ id, message, timer, popover, block, renderedLine: "" });
		if (!this.stopped) this.requestRender();
	}

	/**
	 * The element that takes the pointer at a cell of the document where the last frame drew over the elements: the
	 * root under a legacy overlay, and a scroll view's element under its scroll bar while no legacy overlay is shown.
	 */
	private coverAt(x: number, y: number): Element | undefined {
		const { root } = this.document;
		const { overlays, scrollbars } = this.covers;
		const row = y - this.contentOffset;
		if (overlays.some((patch) => patchCovers(patch, x, row))) return root;
		if (this.hasOverlay()) return undefined;
		const bar = scrollbarAt(scrollbars, y, x);
		return bar && (this.bridge.elementOf(bar.view) ?? root);
	}

	protected override beforeTerminalStart(): void {
		this.disposeDomChrome();
		super.beforeTerminalStart();
	}

	protected override afterTerminalStart(): void {
		super.afterTerminalStart();
		this.queryDocumentColors();
	}

	/** Asks the terminal for the colors that colors with an opacity are mixed with. */
	private queryDocumentColors(): void {
		const update = (colors: TerminalColors) => setTerminalColors(this.document, colors);
		void this.queryTerminalColors({ timeoutMs: TERMINAL_COLORS_TIMEOUT_MS, onLateReply: update }).then(update);
	}

	protected override beforeTerminalStop(options: TuiStopOptions): void {
		this.pendingAutoFocus = undefined;
		this.inDomPaste = false;
		this.domPasteBuffer = "";
		this.pointer.leave();
		this.resetPointerCursor();
		this.disposeDomChrome();
		super.beforeTerminalStop(options);
		this.bridge.detach(this.document);
	}

	private disposeDomChrome(): void {
		for (const entry of this.domFlashEntries) {
			clearTimeout(entry.timer);
			entry.popover.close();
			entry.popover.remove();
		}
		this.domFlashEntries.length = 0;
		if (this.jumpIndicator) {
			this.jumpIndicator.hovered = false;
			this.jumpIndicator.pressed = false;
			this.jumpIndicator.block.style.backgroundColor = undefined;
			this.jumpIndicator.popover.close();
			this.jumpIndicator.popover.remove();
		}
	}

	protected override getExitRestorePrefix(): string {
		const cursorReset = this.sentCursorShape === "default" ? "" : RESET_POINTER_CURSOR;
		return `${cursorReset}${super.getExitRestorePrefix()}`;
	}

	private syncPointerCursor(): void {
		const next = this.pointer.cursorStyle();
		if (next === this.sentCursorShape || !supportsPointerCursorShape()) return;
		this.sentCursorShape = next;
		this.terminal.write(next === "default" ? RESET_POINTER_CURSOR : `\x1b]22;${next}\x07`);
	}

	private resetPointerCursor(): void {
		if (this.sentCursorShape === "default") return;
		this.sentCursorShape = "default";
		this.terminal.write(RESET_POINTER_CURSOR);
	}

	protected override resetRenderState(): void {
		super.resetRenderState();
		this.presentedWidth = 0;
		this.presentedHeight = 0;
		this.images = [];
	}

	protected override layoutFrame(
		root: Component,
		width: number,
		height: number,
		reusableOutput: LayoutRenderCache | undefined,
	): LayoutFrame {
		if (reusableOutput === undefined) this.contentLayouts++;
		const projected = this.getLayoutRoot() === undefined && this.children.length === 0 ? undefined : root;
		let frame = this.bridge.layout(this.document, projected, width, height, reusableOutput);
		if (this.activateInitialDomFocus()) {
			frame = this.bridge.layout(this.document, projected, width, height, frame.renderCache);
		}
		this.syncDomChrome(frame, width, height, 0);
		return frame;
	}

	private ensureJumpIndicator(): DomJumpIndicator {
		if (this.jumpIndicator) return this.jumpIndicator;
		const popover = new Popover();
		popover.closeOnEscape = false;
		popover.closeOnOutsideClick = false;
		Object.assign(popover.style, { cursor: "pointer", userSelect: "none" });
		const block = new TextBlock("");
		block.style.textWrap = "nowrap";
		popover.append(block);
		const indicator: DomJumpIndicator = {
			popover,
			block,
			renderedText: "",
			hovered: false,
			pressed: false,
		};
		popover.addEventListener("pointerenter", () => {
			indicator.hovered = true;
			this.syncJumpIndicatorBackground(indicator);
		});
		popover.addEventListener("pointerleave", () => {
			indicator.hovered = false;
			indicator.pressed = false;
			this.syncJumpIndicatorBackground(indicator);
		});
		popover.addEventListener("pointerup", () => {
			if (!indicator.pressed) return;
			indicator.pressed = false;
			this.syncJumpIndicatorBackground(indicator);
		});
		popover.addEventListener("pointerdown", (event) => {
			if (event.button !== "left" || event.defaultPrevented) return;
			indicator.pressed = true;
			this.syncJumpIndicatorBackground(indicator);
			this.scrollToBottom();
		});
		this.jumpIndicator = indicator;
		return indicator;
	}

	private jumpIndicatorBackground(indicator: DomJumpIndicator): StyleColor | undefined {
		if (this.document.theme?.colors["text"] === undefined) return undefined;
		if (indicator.pressed) return JUMP_INDICATOR_PRESS_BG;
		if (indicator.hovered) return JUMP_INDICATOR_HOVER_BG;
		return undefined;
	}

	private syncJumpIndicatorBackground(indicator: DomJumpIndicator): boolean {
		const next = this.jumpIndicatorBackground(indicator);
		if (indicator.block.style.backgroundColor === next) return false;
		indicator.block.style.backgroundColor = next;
		return true;
	}

	private syncDomChrome(layout: LayoutFrame, width: number, height: number, contentOffset: number): void {
		const previousInLayoutPass = this.inLayoutPass;
		this.inLayoutPass = true;
		try {
			let needsLayout = false;
			const scroller = this.domScrollToEndIndicator ? this[primaryScrollerSymbol](layout) : undefined;
			const clip =
				scroller &&
				scroller.followEnd &&
				!scroller.isFollowingEnd &&
				(!scroller.native || scroller.canScroll)
					? scroller.clip
					: undefined;
			let jumpSpec:
				| { readonly column: number; readonly row: number; readonly width: number; readonly text: string }
				| undefined;
			if (this.domScrollToEndIndicator && scroller && clip && clip.width > 0 && clip.height > 0) {
				const row = clip.y + clip.height - 1;
				if (row >= contentOffset && row - contentOffset < height) {
					const label = truncateToWidth(this.domScrollToEndIndicator(), clip.width, "");
					const labelWidth = visibleWidth(label);
					const column = clip.x + Math.floor((clip.width - labelWidth) / 2);
					const rightEdge = scroller.scrollbarColumn ?? clip.x + clip.width;
					const text = truncateToWidth(label, Math.max(0, rightEdge - column), "");
					const textWidth = visibleWidth(text);
					if (textWidth > 0) jumpSpec = { column, row, width: textWidth, text };
				}
			}

			if (!jumpSpec) {
				const indicator = this.jumpIndicator;
				if (indicator && (indicator.popover.open || indicator.popover.isConnected)) {
					indicator.hovered = false;
					indicator.pressed = false;
					indicator.block.style.backgroundColor = undefined;
					indicator.popover.close();
					indicator.popover.remove();
					needsLayout = true;
				}
			} else {
				const indicator = this.ensureJumpIndicator();
				if (!indicator.popover.isConnected) {
					this.document.root.append(indicator.popover);
					needsLayout = true;
				}
				if (indicator.renderedText !== jumpSpec.text) {
					indicator.renderedText = jumpSpec.text;
					indicator.block.replaceChildren(...spansFromAnsi(jumpSpec.text));
					needsLayout = true;
				}
				if (this.syncJumpIndicatorBackground(indicator)) needsLayout = true;
				const { style } = indicator.popover;
				if (
					style.left !== jumpSpec.column ||
					style.top !== jumpSpec.row ||
					style.width !== jumpSpec.width ||
					style.height !== 1
				) {
					style.left = jumpSpec.column;
					style.top = jumpSpec.row;
					style.width = jumpSpec.width;
					style.height = 1;
					needsLayout = true;
				}
				if (!indicator.popover.open) {
					indicator.popover.show();
					needsLayout = true;
				}
				const stack = topLayerOf(this.document.root);
				const jumpIndex = stack.indexOf(indicator.popover);
				if (jumpIndex > 0) {
					stack.splice(jumpIndex, 1);
					stack.unshift(indicator.popover);
				}
				if (indicator.popover[layoutSymbol].dirty || indicator.popover[layoutSymbol].rect === EMPTY_RECT) {
					needsLayout = true;
				}
			}

			if (this.domFlashEntries.length > 0) {
				const visibleStart = Math.max(0, this.domFlashEntries.length - height);
				for (let index = 0; index < visibleStart; index++) {
					const entry = this.domFlashEntries[index]!;
					if (entry.popover.open || entry.popover.isConnected) {
						entry.popover.close();
						entry.popover.remove();
						needsLayout = true;
					}
				}
				const shownPopovers: ScreenRowPopover[] = [];
				for (let index = visibleStart; index < this.domFlashEntries.length; index++) {
					const entry = this.domFlashEntries[index]!;
					const truncated = truncateToWidth(` ${entry.message} `, width, "");
					const flashWidth = visibleWidth(truncated);
					if (flashWidth <= 0) {
						if (entry.popover.open || entry.popover.isConnected) {
							entry.popover.close();
							entry.popover.remove();
							needsLayout = true;
						}
						continue;
					}
					const row = shownPopovers.length;
					const ansiLine = `\x1b[7m${truncated}\x1b[27m`;
					if (!entry.popover.isConnected) {
						this.document.root.append(entry.popover);
						needsLayout = true;
					}
					if (entry.renderedLine !== ansiLine) {
						entry.renderedLine = ansiLine;
						entry.block.replaceChildren(...spansFromAnsi(ansiLine));
						needsLayout = true;
					}
					if (entry.popover.rowOffset !== contentOffset) {
						entry.popover.rowOffset = contentOffset;
						needsLayout = true;
					}
					if (entry.popover.style.top !== row || entry.popover.style.width !== flashWidth) {
						entry.popover.style.top = row;
						entry.popover.style.width = flashWidth;
						needsLayout = true;
					}
					if (!entry.popover.open) {
						entry.popover.show();
						needsLayout = true;
					}
					if (entry.popover[layoutSymbol].dirty || entry.popover[layoutSymbol].rect === EMPTY_RECT) {
						needsLayout = true;
					}
					shownPopovers.push(entry.popover);
				}
				if (shownPopovers.length > 0) {
					const stack = topLayerOf(this.document.root);
					let atTail = stack.length >= shownPopovers.length;
					if (atTail) {
						const tailStart = stack.length - shownPopovers.length;
						for (let index = 0; index < shownPopovers.length; index++) {
							if (stack[tailStart + index] !== shownPopovers[index]) {
								atTail = false;
								break;
							}
						}
					}
					if (!atTail) {
						for (const popover of shownPopovers) {
							const existing = stack.indexOf(popover);
							if (existing >= 0) stack.splice(existing, 1);
						}
						stack.push(...shownPopovers);
					}
				}
			}

			this.syncedChromeContentOffset = contentOffset;
			if (needsLayout) layoutDocument(this.document, width, height, false);
		} finally {
			this.inLayoutPass = previousInLayoutPass;
		}
	}

	private activateInitialDomFocus(): boolean {
		const focused = super.getFocusedComponent();
		if (focused === null || topModalOf(this.document.root) !== undefined) return false;
		const newlyMounted = this.bridge.consumeNewlyMountedFocusable(focused);
		if (this.pendingAutoFocus !== focused && newlyMounted === undefined) return false;
		const box = newlyMounted ?? this.bridge.elementOf(focused);
		if (!box?.isConnected) return false;
		this.pendingAutoFocus = undefined;
		if (this.document.activeElement !== null) return false;
		const initial = findInitialFocus(box, true);
		if (!initial || !canFocusElement(initial)) return false;
		this.inLayoutPass = true;
		this.syncingFocusDepth++;
		try {
			initial.focus();
		} finally {
			this.syncingFocusDepth--;
			this.inLayoutPass = false;
		}
		return this.document.root[layoutSymbol].dirty;
	}

	/** @internal */
	override [primaryScrollerSymbol](layout?: LayoutFrame): PrimaryScroller {
		const el = this.document.scrollingElement;
		if (
			!el ||
			scrollViewComponentOf(el) !== undefined ||
			layout?.primaryScrollView !== undefined ||
			(!el.isConnected && this.document.root[layoutSymbol].rect !== EMPTY_RECT)
		) {
			return super[primaryScrollerSymbol](layout);
		}
		const ctrl = el[scrollControlSymbol];
		return {
			native: true,
			searchable: el.isConnected,
			get scrollTop() {
				return el.scrollTop;
			},
			get shownHeight() {
				const insets = insetsOf(el[layoutSymbol].style);
				return Math.max(0, el[scrollMetricsSymbol].viewportHeight - insets.top - insets.bottom);
			},
			get canScroll() {
				return el.scrollHeight > el.clientHeight;
			},
			get followEnd() {
				return el.stickToBottom;
			},
			get isFollowingEnd() {
				return ctrl.isStick() && ctrl.isFollowingBottom();
			},
			get needsLayout() {
				return el[layoutSymbol].dirty;
			},
			clip: (() => {
				const placed = placementIn(this.document.root, el);
				if (!placed) return undefined;
				const pBox = paddingBox(el, placed.rect);
				const inner = {
					x: pBox.x,
					y: pBox.y,
					width: pBox.width,
					height: Math.max(0, pBox.height - scrollbarRows(el)),
				};
				return intersect(placed.clip, inner);
			})(),
			scrollbarColumn: (() => {
				const placed = placementIn(this.document.root, el);
				return placed ? scrollbarGeometry(el, placed.rect, "y")?.line : undefined;
			})(),
			scrollBy: (lines) => el[scrollByRowsSymbol](lines),
			scrollTo: (top, options) => ctrl.scrollTo(top, options?.disableFollow === true),
			scrollToStart: () => ctrl.scrollTo(0, false),
			scrollToEnd: () => el.scrollToBottom(),
		};
	}

	/** @internal */
	override [selectionAutoScrollBoundsSymbol](
		scrollView: SelectionScrollView,
	): { readonly top: number; readonly bottom: number } | undefined {
		if (!(scrollView instanceof DomScrollView) || scrollViewComponentOf(scrollView) !== undefined) {
			return super[selectionAutoScrollBoundsSymbol](scrollView);
		}
		const placed = placementIn(this.document.root, scrollView);
		const frame = placed && contentFrame(scrollView, placed.rect, placed.clip);
		if (!frame || frame.clip.width <= 0 || frame.clip.height <= 0) return undefined;
		const top = Math.max(0, frame.clip.y - this.contentOffset);
		const bottom = Math.min(this.terminal.rows - 1, frame.clip.y + frame.clip.height - 1 - this.contentOffset);
		return bottom < top ? undefined : { top, bottom };
	}

	/** @internal */
	override [selectionAutoScrollStepSymbol](scrollView: SelectionScrollView, direction: -1 | 1): boolean {
		if (!(scrollView instanceof DomScrollView) || scrollViewComponentOf(scrollView) !== undefined) {
			return super[selectionAutoScrollStepSymbol](scrollView, direction);
		}
		if (scrollView[scrollByRowsSymbol](direction) === direction) return false;
		if (this.document.root[layoutSymbol].dirty) {
			layoutDocument(
				this.document,
				Math.max(1, this.terminal.columns),
				Math.max(1, this.terminal.rows),
				false,
			);
		}
		return true;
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
				if (!box.input.isFocused) box.focusInput();
				if (this.dispatchKeyboardInput(data)) return;
			}
			originalHandleInput(data);
		};
		component.rendersBox = false;
		this.searchBox = box;
		this.searchComponent = component;
		let overlay: SearchBox | undefined;
		this.syncingFocusDepth++;
		try {
			box.show(this.document);
			overlay = super[showSearchBoxSymbol](component, actions);
		} finally {
			this.syncingFocusDepth--;
		}
		this.searchOverlay = overlay;
		return {
			focus: () => {
				box.focusInput();
			},
			setQuery: (query) => {
				box.setQuery(query);
			},
			isFocused: () => box.input.isFocused,
			hide: () => {
				component.handleInput = originalHandleInput;
				if (this.searchBox === box) {
					this.searchBox = undefined;
					this.searchComponent = undefined;
					this.searchOverlay = undefined;
				}
				this.syncingFocusDepth++;
				try {
					overlay?.hide();
				} finally {
					this.syncingFocusDepth--;
				}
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
		const { width, height, contentOffset } = frame;
		const fullRedraw = width !== this.presentedWidth || height !== this.presentedHeight;
		if (fullRedraw) this.fullRedrawCount += 1;
		if (width !== this.presentedWidth) this.contentRows = new FrameCache((line) => parseAnsiLine(line, width));
		const buffer = this.nextBuffer(width, height);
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
		const search = this[openedSearchSymbol]();
		const index = search?.index;
		setHighlights(
			this.document,
			search && index instanceof ElementSearchIndex ? index.highlights(search.matches, search.current) : undefined,
		);
		paintHighlights(this.document, buffer);
		for (const paint of scrollbars) this.paintScrollbar(buffer, paint, frame.content);

		moveRowsUp(buffer, contentOffset);
		const selected = this.textSelection.range();
		const selectedLayer = selected && this.selectionModel.layerOf(selected);
		if (selected && !selectedLayer) this.selectionModel.highlight(selected, buffer, contentOffset);
		const layers: FrameLayer[] = [{ images: contentImages, boxes: [] }];
		for (const overlay of frame.overlays) layers.push(this.drawPatch(buffer, overlay));
		if (contentOffset !== this.syncedChromeContentOffset) {
			this.syncDomChrome(frame.layout, width, height, contentOffset);
		}
		const screen = { x: 0, y: 0, width, height };
		const popovers = topLayerRects(this.document, contentOffset).map(({ rect, modal }) => (modal ? screen : rect));
		const topLayerCursor = paintTopLayer(this.document, buffer, contentOffset, layers, (element) => {
			if (selected && element === selectedLayer) this.selectionModel.highlight(selected, buffer, contentOffset);
		});
		endDocumentFrame(this.document);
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
		this.terminal.write(
			this.presenter.present(buffer, {
				fullRedraw,
				rewriteRows: imageFrame.rewriteRows,
				before: imageFrame.before,
				images: imageFrame.rewriteRows
					? images.map(({ row, column }, index) => ({ row, column, sequence: imageFrame.lines[index]! }))
					: [],
				imagesLast: imageFrame.drawImagesLast,
				cursor,
				showHardwareCursor: this.getShowHardwareCursor(),
			}),
		);
		this.presentedWidth = width;
		this.presentedHeight = height;
		this.images = images;
		this.contentOffset = contentOffset;
		this.covers = { overlays: frame.overlays, scrollbars };
		this.contentRows.endFrame();
		this.patchLines.endFrame();
		this.scrollbarGlyphs.endFrame();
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
			}
			const glyph = this.scrollbarGlyphs.get(scrollbarGlyph(paint, row));
			const cell = base + paint.column;
			buffer.chars[cell] = glyph.char;
			glyph.style.restyle(buffer, cell);
		}
	}

	private drawPatch(buffer: CellBuffer, patch: ScreenPatch): FrameLayer {
		const images: ImagePlacement[] = [];
		patch.lines.forEach((line, index) => {
			const row = patch.row + index;
			if (row < 0 || row >= buffer.height) return;
			let text = line;
			if (isImageLine(line)) {
				const placed = placeImageLine(line, row, patch.col, buffer.width);
				images.push(...placed.images);
				text = placed.text;
			}
			this.drawPatchLine(buffer, text, patch.col, row, patch.width);
		});
		return { images, boxes: [{ x: patch.col, y: patch.row, width: patch.width, height: patch.lines.length }] };
	}

	private drawPatchLine(buffer: CellBuffer, line: string, col: number, row: number, width: number): void {
		const cells = this.patchLines.get(line);
		const end = Math.min(col + width, buffer.width);
		buffer.writeLine(cells, col, row, col, end);
		const base = row * buffer.width;
		const paddingCell = cells.width - 1;
		for (let index = base + col + cells.width; index < base + end; index++) {
			buffer.chars[index] = SPACE;
			buffer.fg[index] = cells.fg[paddingCell]!;
			buffer.bg[index] = cells.bg[paddingCell]!;
			buffer.attrs[index] = cells.attrs[paddingCell]!;
			buffer.links[index] = cells.links[paddingCell]!;
		}
		for (let index = base + end; index < base + buffer.width && buffer.chars[index] === CONTINUATION; index++) {
			buffer.chars[index] = SPACE;
		}
	}

	private findCursor(
		frame: ScreenFrame,
		scrollbars: readonly ScrollbarPaint[],
	): { row: number; col: number } | null {
		const { content, contentOffset } = frame;
		const markerRows = new Set<number>();
		content.forEach((line, row) => {
			if (line.includes(CURSOR_MARKER)) markerRows.add(row);
		});
		for (const patch of frame.overlays) {
			patch.lines.forEach((line, index) => {
				if (line.includes(CURSOR_MARKER)) markerRows.add(contentOffset + patch.row + index);
			});
		}
		if (markerRows.size === 0) return null;
		const rows = content.map((line, row) =>
			markerRows.has(row) ? withScrollbars(line, row, scrollbars, frame.width) : "",
		);
		return this.extractCursorPosition(this.composeScreen(frame, rows), frame.height);
	}
}

function parseWithPaddingCell(line: string): ParsedLine {
	return parseAnsiLine(`${line} `);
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
	}
}

function collectScrollbars(box: LayoutBox, height: number, paints: DrawnScrollbar[]): DrawnScrollbar[] {
	for (const child of box.children) collectScrollbars(child, height, paints);
	const view = box.scrollView;
	const paint = view ? getScrollbarPaint(box, height) : undefined;
	if (view && paint && paint.firstRow < paint.endRow) paints.push({ ...paint, view });
	return paints;
}

function patchCovers(patch: ScreenPatch, x: number, row: number): boolean {
	return row >= patch.row && row < patch.row + patch.lines.length && x >= patch.col && x < patch.col + patch.width;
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

function moveRowsUp(buffer: CellBuffer, rows: number): void {
	if (rows <= 0) return;
	const offset = Math.min(rows, buffer.height) * buffer.width;
	const fillFrom = buffer.chars.length - offset;
	buffer.chars.copyWithin(0, offset).fill(SPACE, fillFrom);
	buffer.links.copyWithin(0, offset).fill("", fillFrom);
	buffer.fg.copyWithin(0, offset).fill(0, fillFrom);
	buffer.bg.copyWithin(0, offset).fill(0, fillFrom);
	buffer.attrs.copyWithin(0, offset).fill(0, fillFrom);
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
