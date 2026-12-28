import { AltScreenModes, BEGIN_SYNCHRONIZED_OUTPUT, END_SYNCHRONIZED_OUTPUT } from "./alt-screen-modes.ts";
import {
	DOUBLE_CLICK_INTERVAL_MS,
	type SelectionModel,
	type SelectionRange,
	selectionColumns,
	TextSelection,
	topPaddingDelta,
	wordAround,
} from "./alt-screen-selection.ts";
import {
	AltScreenSearchComponent,
	AltScreenSearchIndex,
	type AltScreenSearchMatch,
	type AltScreenSearchResult,
	getAltScreenSearchMatchKey,
} from "./alt-screen-search.ts";
import { AltScreenFlashContainer } from "./components/alt-screen-flash.ts";
import { ScrollView } from "./components/scroll-view.ts";
import type { PointerRoute } from "./dom/pointer.ts";
import { getKeybindings } from "./keybindings.ts";
import { isKeyRelease, matchesKey } from "./keys.ts";
import {
	getLayoutBoxesAt,
	getScrollbarGeometry,
	getScrollViewBox,
	getScrollViewsAt,
	type LayoutBox,
	type LayoutFrame,
	type LayoutRenderCache,
	OSC133_ZONE_PREFIX,
	renderLayoutFrame,
	type ScrollbarGeometry,
} from "./layout.ts";
import { LayoutEffects } from "./layout-effects.ts";
import { getLayoutNode } from "./layout-node.ts";
import { completeScreenLabels, type ScreenLabels } from "./screen-labels.ts";
import type { Terminal } from "./terminal.ts";
import {
	deleteAllKittyImages,
	deleteAllKittyPlacements,
	deleteKittyImage,
	getCapabilities,
	getKittyImagePlacement,
	getKittyImagePlacementRows,
	type ImageProtocol,
	isImageLine,
	setCapabilities,
	type TerminalCapabilities,
} from "./terminal-image.ts";
import {
	CLEAR_TO_LINE_END,
	type Component,
	Container,
	compositeOverlayPatches,
	compositeTuiLine,
	dispatchMouseEvent,
	type LayoutEffect,
	type OverlayBounds,
	overlayViewportStart,
	retargetMouseEvent,
	SEGMENT_RESET,
	type ScreenPatch,
	TuiBase,
	type TuiMouseButton,
	type TuiMouseDispatchResult,
	type TuiMouseDispatchTarget,
	type TuiMouseEvent,
	type TuiStopOptions,
	VIEWPORT_TUI,
	type ViewportTUI,
	WHEEL_GESTURE_MS,
} from "./tui.ts";
import {
	extractAnsiCode,
	getGraphemeCellRange,
	getOsc8LinkAtColumn,
	sliceByColumn,
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
} from "./utils.ts";
import { WheelAxisLock, WheelScrollAccelerator, type WheelScrollLines } from "./wheel-scroll.ts";

const FOCUS_IN = "\x1b[I";
const FOCUS_OUT = "\x1b[O";
const OSC133_PROMPT_START = /^\x1b\]133;A(?:\x07|\x1b\\)/;
const PAGE_SCROLL_OVERLAP = 4;
const ALT_WHEEL_SCROLL_MULTIPLIER = 5;
export const MAX_CACHED_OFFSCREEN_KITTY_IMAGES = 16;
const MAX_CACHED_OFFSCREEN_KITTY_TRANSMISSION_BYTES = 32 * 1024 * 1024;
const MAX_CACHED_OFFSCREEN_KITTY_DECODED_BYTES = 64 * 1024 * 1024;
const COPY_ERROR_FLASH_DURATION_MS = 5000;
// Pre-1.22 Windows ConPTY (OpenConsole) flushes SetConsoleMode transitions on an
// asynchronous RenderThread, which can swallow or overwrite mouse-tracking modes
// written right after setRawMode(true). Re-asserting idempotently at 50ms and 200ms
// covers both normal (~16ms frame) and loaded startup windows.
const WINDOWS_MOUSE_TRACKING_REASSERT_DELAYS_MS = [50, 200] as const;

interface CachedKittyImage {
	transmissionGeneration: number;
	transmissionBytes: number;
	estimatedDecodedBytes: number;
}

export interface ImageFrame {
	readonly before: string;
	readonly rewriteRows: boolean;
	readonly lines: readonly string[];
	readonly drawImagesLast: boolean;
}

export interface ChangedRows {
	readonly any: boolean;
	has(row: number): boolean;
}

export interface SelectionPoint {
	row: number;
	col: number;
	scrollView?: ScrollView;
	/** Whether this point lies between terminal cells rather than on a cell. */
	boundary?: boolean;
}

export interface ScreenSelection {
	readonly start: SelectionPoint;
	readonly end: SelectionPoint;
	readonly firstRow: number;
	readonly endRow: number;
	readonly firstColumn: number;
	readonly endColumn: number;
}

interface SgrMouseEvent {
	button: number;
	x: number;
	y: number;
	release: boolean;
}

interface WheelEvent {
	/** -1 up, or left for the sideways wheel, and 1 down, or right. */
	direction: -1 | 1;
	/** Whether the terminal reported the sideways wheel, button 66 or 67, rather than the wheel up and down. */
	sideways: boolean;
	x: number;
	y: number;
	button: number;
}

/** The wheel event of a report whose button has bit 64 set, and its two lowest bits 0 up, 1 down, 2 left or 3 right. */
function decodeWheel(button: number, x: number, y: number): WheelEvent {
	const direction = button & 3;
	return { direction: direction === 0 || direction === 2 ? -1 : 1, sideways: direction >= 2, x, y, button };
}

/** The scroll view that the last turn of the wheel scrolled, which keeps the turns that go on with it. */
interface WheelGesture {
	readonly scrollView: ScrollView;
	readonly direction: number;
	readonly x: number;
	readonly y: number;
	readonly time: number;
}

interface ScrollbarDrag {
	scrollView: ScrollView;
	grabOffset: number;
}

interface ScrollbarTarget {
	scrollView: ScrollView;
	geometry: ScrollbarGeometry;
}

interface ScrollToEndIndicatorRect {
	row: number;
	column: number;
	width: number;
}

type SearchSelectionMode = "query" | "retain" | "next" | "previous";

/** Finds a query in the content of the primary scroll view, in its content rows and columns. */
export interface SearchIndex {
	/** Undefined when the scroll view has no content to search. */
	search(scrollBox: LayoutBox, query: string): AltScreenSearchResult | undefined;
}

/**
 * Keys of the methods through which TuiDomScreen searches and shows an open search its own way. The package does not
 * export them, so the hosts it exports have no such methods for others to call or override.
 */
export const createSearchIndexSymbol = Symbol("pi-tui.createSearchIndex");
export const openedSearchSymbol = Symbol("pi-tui.openedSearch");
export const showSearchBoxSymbol = Symbol("pi-tui.showSearchBox");
/** Keys of the methods through which TuiDomScreen scrolls its document sideways. The package does not export them. */
export const canScrollSidewaysSymbol = Symbol("pi-tui.canScrollSideways");
export const scrollSidewaysSymbol = Symbol("pi-tui.scrollSideways");
/** Key of the method through which TuiDomScreen tells that a listener cancelled the click of a release. */
export const clickCancelledSymbol = Symbol("pi-tui.clickCancelled");

class ScrollContentSearchIndex implements SearchIndex {
	private readonly lines = new AltScreenSearchIndex();

	search(scrollBox: LayoutBox, query: string): AltScreenSearchResult | undefined {
		const lines = scrollBox.scrollContentLines?.();
		return lines && this.lines.search(lines, query);
	}
}

/** The box an open search shows its query and result in. */
export interface SearchBox {
	/** Gives the box the keyboard focus and puts it on top. */
	focus(): void;
	isFocused(): boolean;
	/** Closes the box, and gives the focus back to where it was if the box has it. */
	hide(): void;
	/** Where the box is on screen, when the host gives the pointer events over it to the search; undefined otherwise. */
	getBounds(): OverlayBounds | undefined;
	/** Syncs a programmatic query update into a host-managed search input. */
	setQuery?(query: string): void;
	/**
	 * Shows what the search found after it ran in a layout pass, and returns whether the frame has to be laid out again
	 * for that. A box that renders its lines with the frame, as an overlay does, has none.
	 */
	update?(): boolean;
}

/** What a press on the search box does, for a host that takes the presses on the box itself. */
export interface SearchBoxActions {
	/** Goes to the next match, or to the previous one for -1. */
	navigate(direction: -1 | 1): void;
	/** Ends the text selection, as a press on an overlay does. */
	clearSelection(): void;
	/** Pastes the clipboard as a press of the right button does elsewhere on the screen; returns whether it pasted. */
	pasteOnRightClick(): boolean;
}

interface ActiveSearch {
	component: AltScreenSearchComponent;
	index: SearchIndex;
	box?: SearchBox;
	query: string;
	matches: AltScreenSearchMatch[];
	selectedIndex: number;
	selectedKey?: string;
	anchorRow: number;
	selectionMode: SearchSelectionMode;
}

export interface SearchHighlightRange {
	startCol: number;
	endCol: number;
	current: boolean;
}

/**
 * `layout` and `content` are in content rows, and the screen shows content row `contentOffset` at its top: an overlay
 * that reaches below the screen pushes the content up. The search highlights, scroll-to-end indicator, overlays,
 * selection and flashes are in screen rows.
 */
export interface ScreenFrame {
	readonly layout: LayoutFrame;
	readonly width: number;
	readonly height: number;
	readonly content: readonly string[];
	readonly contentOffset: number;
	readonly searchHighlights: ReadonlyMap<number, readonly SearchHighlightRange[]>;
	readonly scrollToEndIndicator: ScreenPatch | undefined;
	readonly overlays: readonly ScreenPatch[];
	readonly selection: ScreenSelection | undefined;
	readonly flashes: readonly ScreenPatch[];
}

const NO_SEARCH_HIGHLIGHTS: ReadonlyMap<number, readonly SearchHighlightRange[]> = new Map();

function sanitizeSearchQuery(query: string): string {
	return query.replace(/\r\n|[\r\n\t]/g, " ");
}

interface ScreenSelectionSource {
	readonly terminal: Terminal;
	layout(): LayoutFrame | undefined;
	lines(): readonly string[];
	hasOverlay(): boolean;
}

class ScreenSelectionModel implements SelectionModel<SelectionPoint> {
	private readonly source: ScreenSelectionSource;
	private readonly linesBeforeEffects = new Map<ScrollView, readonly string[]>();

	constructor(source: ScreenSelectionSource) {
		this.source = source;
	}

	pressAt(x: number, y: number): SelectionPoint {
		const layout = this.source.layout();
		const scrollView = !this.source.hasOverlay() && layout ? getScrollViewsAt(layout, x, y)[0] : undefined;
		return this.pointIn(x, y, scrollView);
	}

	pointAt(x: number, y: number, anchor: SelectionPoint): SelectionPoint {
		return this.pointIn(x, y, anchor.scrollView);
	}

	scrollViewOf(point: SelectionPoint): ScrollView | undefined {
		return point.scrollView;
	}

	compare(a: SelectionPoint, b: SelectionPoint): number | undefined {
		return a.scrollView === b.scrollView ? a.row - b.row || a.col - b.col : undefined;
	}

	wordAt(point: SelectionPoint): SelectionRange<SelectionPoint> | undefined {
		const word = wordAround(stripTerminalSequences(this.sourceLine(point)), point.col, visibleWidth);
		return word && { start: { ...point, col: word.start }, end: { ...point, col: word.end, boundary: true } };
	}

	lineAt(point: SelectionPoint): SelectionRange<SelectionPoint> {
		return {
			start: { ...point, col: 0 },
			end: { ...point, col: visibleWidth(this.sourceLine(point)), boundary: true },
		};
	}

	textOf(selection: SelectionRange<SelectionPoint>): string | undefined {
		let sourceLines = this.source.lines();
		if (selection.start.scrollView) {
			const layout = this.source.layout();
			if (!layout) return undefined;
			const contentLines = getScrollViewBox(layout, selection.start.scrollView)?.scrollContentLines?.();
			if (!contentLines) return undefined;
			sourceLines = contentLines;
		}
		const lines: string[] = [];
		for (let row = selection.start.row; row <= selection.end.row; row++) {
			const line = sourceLines[row] ?? "";
			const lineWidth = visibleWidth(line);
			const columns = selectionColumns(row, selection, lineWidth, (column) => getGraphemeCellRange(line, column));
			lines.push(
				stripTerminalSequences(
					sliceByColumn(line, columns.start, Math.max(0, columns.end - columns.start), true),
				).trimEnd(),
			);
		}
		const text = lines.join("\n");
		return text.length === 0 ? undefined : text;
	}

	linkAt(x: number, y: number): string | undefined {
		const { terminal } = this.source;
		return getOsc8LinkAtColumn(
			this.source.lines()[Math.max(0, Math.min(terminal.rows - 1, y))] ?? "",
			Math.max(0, Math.min(terminal.columns - 1, x)),
		);
	}

	beforeEffects(points: readonly SelectionPoint[], layout: LayoutFrame): void {
		this.linesBeforeEffects.clear();
		for (const { scrollView } of points) {
			const lines = scrollView && getScrollViewBox(layout, scrollView)?.scrollContentLines?.();
			if (lines) this.linesBeforeEffects.set(scrollView, lines);
		}
	}

	afterEffects(points: readonly SelectionPoint[], layout: LayoutFrame): Map<SelectionPoint, SelectionPoint> {
		const moved = new Map<SelectionPoint, SelectionPoint>();
		for (const [scrollView, before] of this.linesBeforeEffects) {
			const after = getScrollViewBox(layout, scrollView)?.scrollContentLines?.();
			const delta = after ? topPaddingDelta(before, after) : 0;
			if (delta === 0) continue;
			for (const point of points) {
				if (point.scrollView === scrollView) moved.set(point, { ...point, row: Math.max(0, point.row + delta) });
			}
		}
		return moved;
	}

	onScreen(selection: SelectionRange<SelectionPoint>, layout: LayoutFrame, height: number): ScreenSelection | undefined {
		const { columns } = this.source.terminal;
		const scrollView = selection.start.scrollView;
		if (!scrollView) {
			return {
				start: { ...selection.start },
				end: { ...selection.end },
				firstRow: 0,
				endRow: height,
				firstColumn: 0,
				endColumn: columns,
			};
		}
		const box = getScrollViewBox(layout, scrollView);
		if (!box) return undefined;
		return {
			start: {
				...selection.start,
				row: box.rect.y + selection.start.row - scrollView.scrollTop,
				col: box.rect.x + selection.start.col,
			},
			end: {
				...selection.end,
				row: box.rect.y + selection.end.row - scrollView.scrollTop,
				col: box.rect.x + selection.end.col,
			},
			firstRow: Math.max(0, box.rect.y, box.clip.y),
			endRow: Math.min(height, box.rect.y + box.rect.height, box.clip.y + box.clip.height),
			firstColumn: Math.max(0, box.rect.x, box.clip.x),
			endColumn: Math.min(columns, box.rect.x + box.rect.width, box.clip.x + box.clip.width),
		};
	}

	private pointIn(x: number, y: number, scrollView: ScrollView | undefined): SelectionPoint {
		if (scrollView) {
			const point = this.scrollPointIn(scrollView, x, y);
			if (point) return point;
		}
		const { terminal } = this.source;
		return {
			row: Math.max(0, Math.min(terminal.rows - 1, y)),
			col: Math.max(0, Math.min(terminal.columns - 1, x)),
		};
	}

	private scrollPointIn(scrollView: ScrollView, x: number, y: number): SelectionPoint | undefined {
		const layout = this.source.layout();
		if (!layout) return undefined;
		const box = getScrollViewBox(layout, scrollView);
		if (!box || box.rect.height <= 0 || box.clip.height <= 0) return undefined;
		const visibleTop = Math.max(0, box.rect.y, box.clip.y);
		const visibleBottom = Math.min(
			this.source.terminal.rows - 1,
			box.rect.y + box.rect.height - 1,
			box.clip.y + box.clip.height - 1,
		);
		if (visibleBottom < visibleTop) return undefined;
		const pointerRow = Math.max(visibleTop, Math.min(visibleBottom, y));
		const maxContentRow = Math.max(0, (box.scrollContentLines?.().length ?? 1) - 1);
		return {
			row: Math.max(0, Math.min(maxContentRow, scrollView.scrollTop + pointerRow - box.rect.y)),
			col: Math.max(0, Math.min(box.rect.width - 1, x - box.rect.x)),
			scrollView,
		};
	}

	private sourceLine(point: SelectionPoint): string {
		const layout = this.source.layout();
		if (point.scrollView && layout) {
			const lines = getScrollViewBox(layout, point.scrollView)?.scrollContentLines?.();
			if (lines) return lines[point.row] ?? "";
		}
		return this.source.lines()[point.row] ?? "";
	}
}

export interface TuiAltScreenOptions {
	/**
	 * Logical lines moved for each mouse-wheel event (default: 1). `"auto"` accelerates fast wheel
	 * spins on terminals that send one event per notch. Alt+wheel moves five times as far.
	 * On TuiDomScreen, over a view that scrolls sideways, each event of the sideways wheel moves
	 * as many columns, and each event of the wheel with Shift held, which scrolls sideways there,
	 * twice as many.
	 */
	wheelScrollLines?: WheelScrollLines;
	/** Capture mouse events for viewport scrolling and application-owned text selection. */
	mouse?: boolean;
	/** Ignore mouse-button gestures for this long after terminal focus is reported as regained. */
	refocusMouseGuardMs?: number;
	/** Style a non-current transcript search match. */
	searchMatchStyle?: (text: string) => string;
	/** Style the current transcript search match. */
	searchCurrentMatchStyle?: (text: string) => string;
	/** Style a transcript search navigation button. */
	searchNavigationButtonStyle?: (text: string, hovered: boolean) => string;
	/**
	 * Render a clickable jump-to-end label. It is centered on the last row of a follow-end
	 * primary scroll view while that view is scrolled away from its end.
	 */
	scrollToEndIndicator?: () => string;
	/** Open an OSC 8 hyperlink activated with a primary-button click. */
	openUrl?: (url: string) => void;
	/** Handle an unmodified secondary-button press for clipboard paste. Currently enabled on Windows only. */
	onRightClickPaste?: () => void;
	/** Automatically copy selected text to the clipboard on mouse release (default: true). */
	copyOnSelect?: boolean;
	/**
	 * Copy selected text to the system clipboard. Return `true` on success, an error message to
	 * display on failure, or `false` for a generic error. When omitted, the selection is copied
	 * via an OSC 52 write.
	 */
	copySelection?: (text: string) => Promise<boolean | string>;
	/**
	 * Return the text to show in the search box and in the notices after a copy, in place of the English text. Called
	 * each time the box opens or a notice shows, so an app can change its language while it runs. Labels left out stay in
	 * English.
	 */
	labels?: () => Partial<ScreenLabels>;
}

// Terminals that forward the right-click to mouse-tracking apps and also paste
// the clipboard themselves. pi's synthetic paste would duplicate their paste.
const RIGHT_CLICK_PASTING_TERMINALS = new Set(["vscode", "tabby"]);

function terminalPastesOnRightClick(): boolean {
	const termProgram = process.env['TERM_PROGRAM']?.toLowerCase();
	return termProgram !== undefined && RIGHT_CLICK_PASTING_TERMINALS.has(termProgram);
}

export abstract class AltScreenTuiBase extends TuiBase implements ViewportTUI {
	readonly mode = "fullscreen" as const;
	readonly [VIEWPORT_TUI] = true as const;
	private layoutRoot: Component | undefined;
	private currentLayout: LayoutFrame | undefined;
	private readonly layoutEffects = new LayoutEffects();
	private readonly implicitDocument: Component;
	protected readonly implicitScrollView: ScrollView;
	private readonly flashes: AltScreenFlashContainer;
	private readonly modes: AltScreenModes;
	protected imageProtocol: ImageProtocol = null;
	private savedCapabilities?: TerminalCapabilities;
	private readonly uploadedKittyImages = new Map<number, CachedKittyImage>();
	private selectionDragPointer?: { x: number; y: number };
	private selectionAutoScrollDirection: -1 | 0 | 1 = 0;
	private selectionAutoScrollTimer?: NodeJS.Timeout;
	private scrollbarDrag?: ScrollbarDrag;
	private scrollbarHover?: ScrollView;
	private scrollToEndIndicatorRect?: ScrollToEndIndicatorRect;
	private activeSearch?: ActiveSearch;
	private mouseCapture?: TuiMouseDispatchTarget;
	private mousePressTarget?: TuiMouseDispatchTarget;
	private mousePressPoint?: { x: number; y: number };
	private mousePressMoved = false;
	private lastComponentClick?: {
		timestamp: number;
		count: number;
		component: Component;
		x: number;
		y: number;
	};
	private refocusMouseGuardUntil?: number;
	private readonly wheelScroll: WheelScrollAccelerator;
	private readonly mouseTrackingReassertTimers = new Set<NodeJS.Timeout>();
	private readonly sidewaysWheelScroll: WheelScrollAccelerator;
	private readonly wheelAxisLock = new WheelAxisLock();
	private wheelGesture?: WheelGesture;
	private readonly refocusMouseGuardMs: number;
	private readonly searchMatchStyle: (text: string) => string;
	private readonly searchCurrentMatchStyle: (text: string) => string;
	private readonly searchNavigationButtonStyle: (text: string, hovered: boolean) => string;
	private readonly scrollToEndIndicator?: () => string;
	private readonly openUrl?: (url: string) => void;
	private readonly onRightClickPaste?: () => void;
	private readonly labels: () => ScreenLabels;
	private copyOnSelect: boolean;
	protected readonly copySelection?: (text: string) => Promise<boolean | string>;

	constructor(
		terminal: Terminal,
		showHardwareCursor?: boolean,
		logDirectory?: string,
		options: TuiAltScreenOptions = {},
	) {
		super(terminal, showHardwareCursor, logDirectory);
		this.implicitDocument = {
			render: (width) => super.render(width),
			handleMouse: (event) => super.handleMouse(event),
			invalidate: () => {
				for (const child of this.children) child.invalidate();
			},
		};
		this.implicitScrollView = new ScrollView(this.implicitDocument, { follow: "end", primary: true });
		this.flashes = new AltScreenFlashContainer(() => this.requestRender());
		this.wheelScroll = new WheelScrollAccelerator(options.wheelScrollLines ?? 1);
		this.sidewaysWheelScroll = new WheelScrollAccelerator(options.wheelScrollLines ?? 1);
		this.modes = new AltScreenModes(options.mouse ?? true);
		this.refocusMouseGuardMs = Math.max(0, options.refocusMouseGuardMs ?? 0);
		this.searchMatchStyle = options.searchMatchStyle ?? ((text) => `\x1b[4m${text}\x1b[24m`);
		this.searchCurrentMatchStyle = options.searchCurrentMatchStyle ?? ((text) => `\x1b[1;7m${text}\x1b[22;27m`);
		this.searchNavigationButtonStyle = options.searchNavigationButtonStyle ?? ((text) => text);
		this.scrollToEndIndicator = options.scrollToEndIndicator;
		this.openUrl = options.openUrl;
		this.onRightClickPaste = options.onRightClickPaste;
		this.labels = () => completeScreenLabels(options.labels?.());
		this.copyOnSelect = options.copyOnSelect ?? true;
		this.copySelection = options.copySelection;
		this.addInputListener((data) => this.handleViewportInput(data));
	}

	get viewportTop(): number {
		return this.getPrimaryScrollView().scrollTop;
	}

	get isFollowingOutput(): boolean {
		return this.getPrimaryScrollView().isFollowingEnd;
	}

	setWheelScrollLines(lines: WheelScrollLines): void {
		this.wheelScroll.setLines(lines);
		this.sidewaysWheelScroll.setLines(lines);
	}

	getCopyOnSelect(): boolean {
		return this.copyOnSelect;
	}

	setCopyOnSelect(enabled: boolean): void {
		this.copyOnSelect = enabled;
	}

	hasActiveSelection(): boolean {
		return this.textSelection.text() !== undefined;
	}

	async copyActiveSelectionToClipboard(): Promise<boolean> {
		const text = this.textSelection.text();
		if (!text) return false;
		return this.copyTextToClipboard(text);
	}

	resetTextSelection(): void {
		this.stopSelectionAutoScroll();
		this.textSelection.clear();
		this.textSelection.forgetClicks();
	}

	setLayoutRoot(component: Component | undefined): void {
		if (this.layoutRoot === component) return;
		this.layoutRoot = component;
		this.currentLayout = undefined;
		this.requestRender();
	}

	getLayoutRoot(): Component | undefined {
		return this.layoutRoot;
	}

	addLayoutEffect(effect: LayoutEffect): () => void {
		return this.layoutEffects.add(effect);
	}

	override requestRender(force = false): void {
		if (this.layoutEffects.deferRender(force)) return;
		super.requestRender(force);
	}

	protected override requestViewRender(): void {
		if (this.layoutEffects.deferViewRender()) return;
		super.requestViewRender();
	}

	protected override requestImmediateRender(): void {
		if (this.layoutEffects.deferRender(false)) return;
		super.requestImmediateRender();
	}

	override render(width: number): readonly string[] {
		return this.layoutRoot?.render(width) ?? super.render(width);
	}

	protected override getMountedRoots(): readonly Component[] {
		return this.layoutRoot ? [this.layoutRoot] : this.children;
	}

	private getPrimaryScrollView(): ScrollView {
		return this.currentLayout?.primaryScrollView ?? this.implicitScrollView;
	}

	private hasSearchableScrollView(): boolean {
		return this.layoutRoot === undefined || this.currentLayout?.primaryScrollView !== undefined;
	}

	private ensureCurrentLayout(): void {
		if (
			this.layoutRoot !== undefined &&
			this.currentLayout === undefined &&
			!this.stopped &&
			this.modes.active &&
			!this.layoutEffects.active
		) {
			this.renderNow();
		}
	}

	private ensureLayoutForSearch(): boolean {
		if (this.stopped || !this.modes.active || this.isTranscriptInert()) return false;
		if (this.layoutRoot === undefined) return true;
		this.ensureCurrentLayout();
		return (
			!this.stopped &&
			this.modes.active &&
			!this.isTranscriptInert() &&
			this.currentLayout?.primaryScrollView !== undefined
		);
	}

	protected override beforeTerminalStart(): void {
		this.clearMouseTrackingReassertTimers();
		this.resetTextSelection();
		this.stopScrollbarHover();
		this.stopScrollbarDrag();
		this.flashes.dispose();
		const capabilities = getCapabilities();
		this.imageProtocol = capabilities.images;
		this.uploadedKittyImages.clear();
		if (capabilities.images === "iterm2") {
			this.savedCapabilities = capabilities;
			setCapabilities({ ...capabilities, images: null });
			this.invalidate();
		}
		this.clearComponentMouseGesture();
		this.lastComponentClick = undefined;
		this.resetRenderState();
		this.terminal.write(this.modes.enter());
	}

	protected override afterTerminalStart(): void {
		super.afterTerminalStart();
		this.clearMouseTrackingReassertTimers();
		if (this.stopped || !this.modes.active) return;
		const mouseSequence = this.modes.mouseTracking;
		if (!mouseSequence) return;
		this.terminal.write(mouseSequence);
		this.scheduleWindowsMouseTrackingReassert();
	}

	private clearMouseTrackingReassertTimers(): void {
		for (const timer of this.mouseTrackingReassertTimers) clearTimeout(timer);
		this.mouseTrackingReassertTimers.clear();
	}

	private scheduleWindowsMouseTrackingReassert(): void {
		this.clearMouseTrackingReassertTimers();
		if (process.platform !== "win32") return;
		for (const delayMs of WINDOWS_MOUSE_TRACKING_REASSERT_DELAYS_MS) {
			let timer: NodeJS.Timeout | undefined;
			timer = setTimeout(() => {
				if (timer !== undefined) this.mouseTrackingReassertTimers.delete(timer);
				if (this.stopped || !this.modes.active) return;
				const mouseSequence = this.modes.mouseTracking;
				if (mouseSequence) this.terminal.write(mouseSequence);
			}, delayMs);
			timer.unref?.();
			this.mouseTrackingReassertTimers.add(timer);
		}
	}

	protected override beforeTerminalStop(_options: TuiStopOptions): void {
		this.clearMouseTrackingReassertTimers();
		this.closeSearch();
		this.stopSelectionAutoScroll();
		this.textSelection.stopPressing();
		this.stopScrollbarHover();
		this.stopScrollbarDrag();
		this.clearComponentMouseGesture();
		this.flashes.dispose();
		const restore = this.modes.restore(this.deleteKittyImages());
		if (restore === undefined) return;
		this.terminal.write(restore);
		this.uploadedKittyImages.clear();
	}

	protected override afterTerminalStop(options: TuiStopOptions): void {
		this.clearMouseTrackingReassertTimers();
		const output = this.modes.leave(options.preserveScreen === true, this.terminal.columns, (width) =>
			this.resolveFakeCursors(this.render(width)),
		);
		if (output === undefined) return;
		this.terminal.write(output);
		if (this.savedCapabilities) {
			setCapabilities(this.savedCapabilities);
			this.savedCapabilities = undefined;
		}
	}

	protected override getExitRestorePrefix(): string {
		this.clearMouseTrackingReassertTimers();
		return this.modes.exitRestorePrefix(super.getExitRestorePrefix());
	}

	protected override getExitRestoreSuffix(): string {
		return this.modes.exitRestoreSuffix(super.getExitRestoreSuffix());
	}

	private deleteKittyImages(): string {
		return this.imageProtocol === "kitty" ? deleteAllKittyImages() : "";
	}

	private prepareKittyScreen(screen: readonly string[]): { lines: string[]; evictedImageDeletion: string } {
		const visibleImageIds = new Set<number>();
		const lines = screen.map((line) => {
			const placement = getKittyImagePlacement(line);
			if (!placement) return line;
			visibleImageIds.add(placement.imageId);

			const cachedImage = this.uploadedKittyImages.get(placement.imageId);
			const nextCachedImage = {
				transmissionGeneration: placement.transmissionGeneration,
				transmissionBytes: placement.transmissionBytes,
				estimatedDecodedBytes: placement.estimatedDecodedBytes,
			};
			if (cachedImage) this.uploadedKittyImages.delete(placement.imageId);
			this.uploadedKittyImages.set(placement.imageId, nextCachedImage);

			return cachedImage?.transmissionGeneration === placement.transmissionGeneration
				? placement.replacementLine
				: line;
		});

		let cachedOffscreenImageCount = 0;
		let cachedOffscreenTransmissionBytes = 0;
		let cachedOffscreenDecodedBytes = 0;
		for (const [imageId, cachedImage] of this.uploadedKittyImages) {
			if (visibleImageIds.has(imageId)) continue;
			cachedOffscreenImageCount += 1;
			cachedOffscreenTransmissionBytes += cachedImage.transmissionBytes;
			cachedOffscreenDecodedBytes += cachedImage.estimatedDecodedBytes;
		}

		let evictedImageDeletion = "";
		for (const [imageId, cachedImage] of this.uploadedKittyImages) {
			if (
				cachedOffscreenImageCount <= MAX_CACHED_OFFSCREEN_KITTY_IMAGES &&
				cachedOffscreenTransmissionBytes <= MAX_CACHED_OFFSCREEN_KITTY_TRANSMISSION_BYTES &&
				cachedOffscreenDecodedBytes <= MAX_CACHED_OFFSCREEN_KITTY_DECODED_BYTES
			) {
				break;
			}
			if (visibleImageIds.has(imageId)) continue;
			evictedImageDeletion += deleteKittyImage(imageId);
			this.uploadedKittyImages.delete(imageId);
			cachedOffscreenImageCount -= 1;
			cachedOffscreenTransmissionBytes -= cachedImage.transmissionBytes;
			cachedOffscreenDecodedBytes -= cachedImage.estimatedDecodedBytes;
		}
		return { lines, evictedImageDeletion };
	}

	protected prepareImageFrame(
		screen: readonly string[],
		previous: readonly string[],
		fullRedraw: boolean,
		changedRows: ChangedRows,
	): ImageFrame {
		const imageAnchorsNeedRedraw =
			changedRows.any &&
			screen.some((line, row) => {
				const previousLine = previous[row] ?? "";
				if (line.length === 0 && previousLine.length === 0) return false;
				return changedRows.has(row) && (isImageLine(line) || isImageLine(previousLine));
			});
		const imageCellsNeedRedraw =
			!imageAnchorsNeedRedraw &&
			this.imageProtocol === "kitty" &&
			changedRows.any &&
			screen.some((line, row) => {
				const placementRows = getKittyImagePlacementRows(line);
				if (placementRows === undefined) return false;
				const end = Math.min(row + placementRows, screen.length);
				for (let coveredRow = row; coveredRow < end; coveredRow++) {
					if (changedRows.has(coveredRow)) return true;
				}
				return false;
			});
		return this.imageFrame(screen, fullRedraw, imageAnchorsNeedRedraw || imageCellsNeedRedraw);
	}

	protected imageFrame(screen: readonly string[], fullRedraw: boolean, imagesNeedRedraw: boolean): ImageFrame {
		const redrawImages = fullRedraw || imagesNeedRedraw;
		const hadUploadedKittyImages = this.uploadedKittyImages.size > 0;
		const preparedKittyScreen =
			redrawImages && this.imageProtocol === "kitty"
				? this.prepareKittyScreen(screen)
				: { lines: screen, evictedImageDeletion: "" };

		let before = "";
		if (fullRedraw) {
			if (this.imageProtocol === "kitty" && hadUploadedKittyImages) {
				// Kitty frees image data without placements on ED 2, which would break placement-only reuse.
				// Every row is written over up to its last column, so keep the uploads and skip the screen clear.
				before += deleteAllKittyPlacements();
			} else {
				before += `${this.deleteKittyImages()}\x1b[2J`;
			}
		} else if (imagesNeedRedraw) {
			if (this.imageProtocol === "iterm2") before += "\x1b[2J";
			else if (this.imageProtocol === "kitty") before += deleteAllKittyPlacements();
		}
		before += preparedKittyScreen.evictedImageDeletion;

		return {
			before,
			rewriteRows: redrawImages,
			lines: preparedKittyScreen.lines,
			// Some terminals store Kitty images in the cells they cover (WezTerm, xterm.js's image addon in Orca),
			// so clearing or writing a covered row erases that part of the image. Draw placements after every clear
			// and text write so nothing later intersects them. Terminals that keep images on a separate layer
			// (Kitty, Ghostty) render the same result; text-only frames keep the interleaved output.
			drawImagesLast: redrawImages && this.imageProtocol === "kitty" && screen.some(isImageLine),
		};
	}

	protected override resetRenderState(): void {
		this.currentLayout = undefined;
	}

	scrollBy(lines: number): void {
		this.getPrimaryScrollView().scrollBy(lines);
		this.requestViewRender();
	}

	scrollToTop(): void {
		this.getPrimaryScrollView().scrollToStart();
		this.requestViewRender();
	}

	scrollToBottom(): void {
		this.getPrimaryScrollView().scrollToEnd();
		this.requestViewRender();
	}

	private scrollToPrompt(direction: -1 | 1): void {
		if (!this.currentLayout) return;
		const scrollView = this.getPrimaryScrollView();
		const lines = getScrollViewBox(this.currentLayout, scrollView)?.scrollContentLines?.();
		if (!lines) return;

		for (let row = scrollView.scrollTop + direction; row >= 0 && row < lines.length; row += direction) {
			if (!OSC133_PROMPT_START.test(lines[row] ?? "")) continue;
			scrollView.scrollTo(row);
			this.requestViewRender();
			return;
		}
	}

	openSearch(query?: string): void {
		if (this.isTranscriptInert()) return;
		const sanitized = query === undefined ? undefined : sanitizeSearchQuery(query);
		if (!this.activeSearch && !this.ensureLayoutForSearch()) return;
		const existing = this.activeSearch;
		if (existing) {
			this.ensureCurrentLayout();
			if (this.activeSearch !== existing || this.isTranscriptInert()) return;
			existing.box?.focus();
			if (sanitized !== undefined) {
				existing.component.setQuery(sanitized);
				existing.box?.setQuery?.(sanitized);
				if (sanitized !== existing.query) {
					existing.query = sanitized;
					existing.component.setResult(-1, 0);
				}
				existing.anchorRow = this.getPrimaryScrollView().scrollTop;
				existing.selectionMode = "query";
			}
			this.requestImmediateRender();
			return;
		}

		const component = new AltScreenSearchComponent(
			(nextQuery) => this.updateSearchQuery(nextQuery),
			this.searchNavigationButtonStyle,
			this.labels(),
		);
		if (sanitized !== undefined) {
			component.setQuery(sanitized);
		}
		const search: ActiveSearch = {
			component,
			index: this[createSearchIndexSymbol](),
			query: sanitized ?? "",
			matches: [],
			selectedIndex: -1,
			anchorRow: this.getPrimaryScrollView().scrollTop,
			selectionMode: "query",
		};
		this.activeSearch = search;
		search.box = this[showSearchBoxSymbol](component, {
			navigate: (direction) => this.navigateSearch(direction),
			clearSelection: () => this.clearTextSelection(),
			pasteOnRightClick: () => this.pasteOnRightClick(),
		});
		this.requestImmediateRender();
	}

	/**
	 * @internal Shows the search box as an overlay at the top right of the screen, and focuses it. Presses on the overlay
	 * go through the mouse handling of this host, so it leaves `actions` unused.
	 */
	[showSearchBoxSymbol](component: AltScreenSearchComponent, _actions: SearchBoxActions): SearchBox {
		return this.showOverlay(component, {
			anchor: "top-right",
			width: "40%",
			minWidth: 32,
			margin: 1,
		});
	}

	/** @internal Searches the rendered lines of the primary scroll view's content. */
	[createSearchIndexSymbol](): SearchIndex {
		return new ScrollContentSearchIndex();
	}

	/**
	 * @internal The open search: the index that found its matches, the matches, and the index of the current one, -1 for
	 * none. Undefined while no search is open.
	 */
	[openedSearchSymbol]():
		| { readonly index: SearchIndex; readonly matches: readonly AltScreenSearchMatch[]; readonly current: number }
		| undefined {
		const search = this.activeSearch;
		return search && { index: search.index, matches: search.matches, current: search.selectedIndex };
	}

	protected closeSearch(): void {
		const search = this.activeSearch;
		if (!search) return;
		this.activeSearch = undefined;
		search.box?.hide();
		this.requestRender();
	}

	protected updateSearchQuery(query: string): void {
		const search = this.activeSearch;
		if (!search || query === search.query) return;
		const selected = search.matches[search.selectedIndex];
		search.anchorRow = selected?.segments[0]?.row ?? this.getPrimaryScrollView().scrollTop;
		search.query = query;
		search.selectionMode = "query";
		search.component.setResult(-1, 0);
		this.requestRender();
	}

	private navigateSearch(direction: -1 | 1): void {
		const search = this.activeSearch;
		if (!search?.query) return;
		search.selectionMode = direction < 0 ? "previous" : "next";
		this.requestRender();
	}

	private getSearchNavigationDirectionAt(x: number, y: number): -1 | 1 | undefined {
		const search = this.activeSearch;
		const bounds = search?.box?.getBounds();
		if (!search || !bounds) return undefined;
		if (x < bounds.col || x >= bounds.col + bounds.width || y < bounds.row || y >= bounds.row + bounds.height) {
			return undefined;
		}
		return search.component.getNavigationDirectionAt(y - bounds.row, x - bounds.col);
	}

	private handleSearchMouseEvent(event: SgrMouseEvent): boolean {
		const search = this.activeSearch;
		if (!search) return false;
		const direction = this.getSearchNavigationDirectionAt(event.x, event.y);
		if (search.component.setHoveredNavigationDirection(direction)) this.requestRender();
		if (direction === undefined || event.release || (event.button & 32) !== 0 || (event.button & 3) !== 0) {
			return false;
		}
		this.navigateSearch(direction);
		return true;
	}

	private refreshSearch(
		layout: LayoutFrame,
		options: { retainIndex?: boolean; revealSelection?: boolean } = {},
	): boolean {
		const search = this.activeSearch;
		if (!search) return false;
		const scrollView = layout.primaryScrollView ?? this.implicitScrollView;
		const box = getScrollViewBox(layout, scrollView);
		const result = box && search.query.trim() ? search.index.search(box, search.query) : undefined;
		if (!result) {
			search.matches = [];
			search.selectedIndex = -1;
			search.selectedKey = undefined;
			search.selectionMode = "retain";
			search.component.setResult(-1, 0);
			return false;
		}

		const shouldRevealSelection = options.revealSelection || search.selectionMode !== "retain";
		const matches = result.matches;
		search.matches = matches;
		if (!result.changed && search.selectionMode === "retain" && !shouldRevealSelection) return false;

		// A layout effect can shift rows without changing the selected occurrence.
		const exactIndex =
			result.changed && !options.retainIndex
				? search.selectedKey
					? matches.findIndex((match) => getAltScreenSearchMatchKey(match) === search.selectedKey)
					: -1
				: Math.min(search.selectedIndex, matches.length - 1);
		let selectedIndex = -1;
		if (matches.length > 0) {
			if (search.selectionMode === "query") {
				let low = 0;
				let high = matches.length;
				while (low < high) {
					const middle = low + Math.floor((high - low) / 2);
					if ((matches[middle]!.segments[0]?.row ?? 0) < search.anchorRow) low = middle + 1;
					else high = middle;
				}
				selectedIndex = low < matches.length ? low : 0;
			} else if (search.selectionMode === "next") {
				const baseIndex = exactIndex >= 0 ? exactIndex : Math.min(search.selectedIndex, matches.length - 1);
				selectedIndex = baseIndex < 0 ? 0 : (baseIndex + 1) % matches.length;
			} else if (search.selectionMode === "previous") {
				const baseIndex = exactIndex >= 0 ? exactIndex : Math.min(search.selectedIndex, matches.length - 1);
				selectedIndex = baseIndex < 0 ? matches.length - 1 : (baseIndex - 1 + matches.length) % matches.length;
			} else {
				selectedIndex =
					exactIndex >= 0 ? exactIndex : Math.min(Math.max(0, search.selectedIndex), matches.length - 1);
			}
		}

		search.selectedIndex = selectedIndex;
		search.selectedKey = selectedIndex >= 0 ? getAltScreenSearchMatchKey(matches[selectedIndex]!) : undefined;
		search.selectionMode = "retain";
		search.component.setResult(selectedIndex, matches.length);
		if (!shouldRevealSelection) return false;

		const selected = matches[selectedIndex];
		const firstSegment = selected?.segments[0];
		const lastSegment = selected?.segments[selected.segments.length - 1];
		if (!box || !firstSegment || !lastSegment || scrollView.viewportHeight <= 0) return false;
		const before = scrollView.scrollTop;
		const visibleBottom = before + scrollView.viewportHeight - 1;
		let target = before;
		if (firstSegment.row < before || lastSegment.row > visibleBottom) {
			target = firstSegment.row - Math.floor(scrollView.viewportHeight / 3);
		}
		scrollView.scrollTo(target, { disableFollow: true });
		return scrollView.scrollTop !== before;
	}

	/** Show a transient message in the alternate-screen flash stack. */
	flash(message: string, durationMs?: number): void {
		this.flashes.flash(message, durationMs);
	}

	protected isTranscriptInert(): boolean {
		return false;
	}

	protected handlesSearchCloseInKeyboardPipeline(): boolean {
		return false;
	}

	protected jumpsBetweenPrompts(): boolean {
		return true;
	}

	/** Focused overlays and components that capture viewport input receive viewport keys instead of the transcript. */
	protected shouldDeferViewportInput(): boolean {
		if (this.isTranscriptInert()) return true;
		if (this.getFocusedComponent()?.capturesViewportInput) return true;
		return this.isOverlayFocused() && this.activeSearch?.box?.isFocused() !== true;
	}

	private clearComponentMouseGesture(): void {
		this.mouseCapture = undefined;
		this.mousePressTarget = undefined;
		this.mousePressPoint = undefined;
		this.mousePressMoved = false;
	}

	private handleViewportInput(data: string): { consume?: boolean } | undefined {
		if (data === FOCUS_OUT) {
			const selection = this.textSelection;
			const droppedSelection = selection.pressing && selection.range() !== undefined;
			if (selection.pressing) selection.clear();
			selection.forgetClicks();
			this.stopSelectionAutoScroll();
			this.stopScrollbarHover();
			if (this.activeSearch?.component.setHoveredNavigationDirection(undefined)) this.requestRender();
			this.stopScrollbarDrag();
			this.clearComponentMouseGesture();
			this.lastComponentClick = undefined;
			this.wheelGesture = undefined;
			this.pointerLeftTerminal();
			if (droppedSelection) this.requestRender();
			// Do not consume focus reports: app-level input listeners (terminal
			// focus tracking for notifications, clipboard-image hints) rely on
			// them too, and the main-screen renderer lets them through.
			return undefined;
		}
		if (data === FOCUS_IN) {
			if (this.refocusMouseGuardMs > 0) this.refocusMouseGuardUntil = Date.now() + this.refocusMouseGuardMs;
			return undefined;
		}

		const wheelEvent = this.parseWheelEvent(data);
		if (wheelEvent) {
			this.scrollUnderPointer(wheelEvent.x, wheelEvent.y, () => this.handleWheelEvent(wheelEvent));
			this.afterPointerEvent();
			return { consume: true };
		}
		const mouseEvent = this.parseSgrMouseEvent(data);
		if (mouseEvent) {
			if (this.refocusMouseGuardUntil !== undefined && Date.now() < this.refocusMouseGuardUntil) {
				return { consume: true };
			}
			this.handleMouseEvent(mouseEvent);
			this.afterPointerEvent();
			return { consume: true };
		}
		if (this.isMouseSequence(data)) return { consume: true };

		const keybindings = getKeybindings();
		const isRelease = isKeyRelease(data);
		// When the primary scroll view has nothing to scroll (short content, or a
		// full-screen component mounted as the layout root), let navigation keys
		// fall through to the focused component instead of consuming them.
		const primaryScrollable = this.getPrimaryScrollView().canScroll;
		if (!this.isTranscriptInert() && keybindings.matches(data, "tui.altScreen.search")) {
			if (this.activeSearch) {
				if (!isRelease) this.closeSearch();
				return { consume: true };
			}
			if (isRelease ? this.hasSearchableScrollView() : this.ensureLayoutForSearch()) {
				if (!isRelease && !this.activeSearch) this.openSearch();
				return { consume: true };
			}
		}
		if (!this.isTranscriptInert() && this.activeSearch?.box?.isFocused()) {
			if (keybindings.matches(data, "tui.altScreen.searchNext")) {
				if (!isRelease) this.navigateSearch(1);
				return { consume: true };
			}
			if (keybindings.matches(data, "tui.altScreen.searchPrevious")) {
				if (!isRelease) this.navigateSearch(-1);
				return { consume: true };
			}
			if (
				keybindings.matches(data, "tui.altScreen.searchClose") &&
				!(this.handlesSearchCloseInKeyboardPipeline() && matchesKey(data, "escape"))
			) {
				if (!isRelease) this.closeSearch();
				return { consume: true };
			}
		}
		if (this.shouldDeferViewportInput()) return undefined;
		if (primaryScrollable && keybindings.matches(data, "tui.altScreen.pageUp")) {
			if (!isRelease) {
				this.scrollBy(-Math.max(1, this.getPrimaryScrollView().viewportHeight - PAGE_SCROLL_OVERLAP));
			}
			return { consume: true };
		}
		if (primaryScrollable && keybindings.matches(data, "tui.altScreen.pageDown")) {
			if (!isRelease) {
				this.scrollBy(Math.max(1, this.getPrimaryScrollView().viewportHeight - PAGE_SCROLL_OVERLAP));
			}
			return { consume: true };
		}
		if (primaryScrollable && keybindings.matches(data, "tui.altScreen.halfPageUp")) {
			if (!isRelease) this.scrollBy(-Math.max(1, Math.floor(this.getPrimaryScrollView().viewportHeight / 2)));
			return { consume: true };
		}
		if (primaryScrollable && keybindings.matches(data, "tui.altScreen.halfPageDown")) {
			if (!isRelease) this.scrollBy(Math.max(1, Math.floor(this.getPrimaryScrollView().viewportHeight / 2)));
			return { consume: true };
		}
		if (primaryScrollable && keybindings.matches(data, "tui.altScreen.lineUp")) {
			if (!isRelease) this.scrollBy(-1);
			return { consume: true };
		}
		if (primaryScrollable && keybindings.matches(data, "tui.altScreen.lineDown")) {
			if (!isRelease) this.scrollBy(1);
			return { consume: true };
		}
		if (primaryScrollable && keybindings.matches(data, "tui.altScreen.previousPrompt")) {
			if (!this.jumpsBetweenPrompts()) return undefined;
			if (!isRelease) this.scrollToPrompt(-1);
			return { consume: true };
		}
		if (primaryScrollable && keybindings.matches(data, "tui.altScreen.nextPrompt")) {
			if (!this.jumpsBetweenPrompts()) return undefined;
			if (!isRelease) this.scrollToPrompt(1);
			return { consume: true };
		}
		if (primaryScrollable && keybindings.matches(data, "tui.altScreen.top")) {
			if (!isRelease) this.scrollToTop();
			return { consume: true };
		}
		if (primaryScrollable && keybindings.matches(data, "tui.altScreen.bottom")) {
			if (!isRelease) this.scrollToBottom();
			return { consume: true };
		}
		return undefined;
	}

	private decodeMouseButton(button: number): TuiMouseButton {
		switch (button & 3) {
			case 0:
				return "left";
			case 1:
				return "middle";
			case 2:
				return "right";
			default:
				return "none";
		}
	}

	private createMouseEvent(
		type: TuiMouseEvent["type"],
		button: number,
		x: number,
		y: number,
		extra: Partial<Pick<TuiMouseEvent, "wheelDelta" | "clickCount">> = {},
	): TuiMouseEvent {
		return {
			type,
			button: type === "wheel" ? "none" : this.decodeMouseButton(button),
			x,
			y,
			screenX: x,
			screenY: y,
			width: Math.max(1, this.terminal.columns),
			height: Math.max(1, this.terminal.rows),
			shift: (button & 4) !== 0,
			alt: (button & 8) !== 0,
			ctrl: (button & 16) !== 0,
			...(extra.wheelDelta === undefined ? {} : { wheelDelta: extra.wheelDelta }),
			...(extra.clickCount === undefined ? {} : { clickCount: extra.clickCount }),
		};
	}

	private dispatchMouseToLayout(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
		if (!this.currentLayout) return undefined;
		const visited = new Set<Component>();
		const boxes = getLayoutBoxesAt(this.currentLayout, event.screenX, event.screenY);
		for (const box of boxes) {
			if (visited.has(box.component)) continue;
			const layoutNode = getLayoutNode(box.component);
			if (
				layoutNode &&
				(box.component.handleMouse === Container.prototype.handleMouse ||
					(layoutNode.type === "box" && layoutNode.skipLayoutMouseDispatch))
			) {
				continue;
			}
			visited.add(box.component);
			// lineOffset crops the top of an over-tall component so its cursor row
			// stays visible; local coordinates must use the uncropped frame.
			const result = dispatchMouseEvent(box.component, {
				...event,
				x: event.screenX - box.rect.x,
				y: event.screenY - box.rect.y + (box.lineOffset ?? 0),
				width: box.rect.width,
				height: box.lines?.length ?? box.rect.height,
			});
			if (result) return result;
		}
		return undefined;
	}

	private applyMouseDispatchResult(event: TuiMouseEvent, result: TuiMouseDispatchResult): boolean {
		const focusTarget = this.resolveMouseFocusTarget(result.focusTarget ?? result.target.component);
		const shouldFocus = result.focus === true && !(this.activeSearch && event.type === "wheel");
		const focusChanged = shouldFocus && this.getFocusedComponent() !== focusTarget;
		if (shouldFocus) {
			if (this.activeSearch && focusTarget !== this.activeSearch.component) {
				this.closeSearch();
			}
			this.setFocus(focusTarget);
		}
		if (result.capture) this.mouseCapture = result.target;
		return (
			result.render ??
			(focusChanged ||
				event.type === "press" ||
				event.type === "click" ||
				event.type === "drag" ||
				event.type === "wheel")
		);
	}

	private dispatchMouseToTarget(
		event: TuiMouseEvent,
		target: TuiMouseDispatchTarget,
	): TuiMouseDispatchResult | undefined {
		return dispatchMouseEvent(target.component, retargetMouseEvent(event, target));
	}

	private getComponentClickCount(target: TuiMouseDispatchTarget, x: number, y: number): number {
		const now = Date.now();
		const previous = this.lastComponentClick;
		const count =
			previous &&
			now - previous.timestamp <= DOUBLE_CLICK_INTERVAL_MS &&
			previous.component === target.component &&
			Math.abs(previous.x - x) <= 1 &&
			previous.y === y
				? (previous.count % 3) + 1
				: 1;
		this.lastComponentClick = { timestamp: now, count, component: target.component, x, y };
		return count;
	}

	private clearTextSelection(): void {
		this.stopSelectionAutoScroll();
		this.textSelection.clear();
	}

	private handleMouseEvent(raw: SgrMouseEvent): void {
		this.wheelGesture = undefined;
		const isMotion = (raw.button & 32) !== 0;
		const type: TuiMouseEvent["type"] = raw.release
			? "release"
			: isMotion
				? this.decodeMouseButton(raw.button) === "none"
					? "move"
					: "drag"
				: "press";
		if (type === "move" && this.movesEndPresses()) this.releaseLostPress();
		const event = this.createMouseEvent(type, raw.button, raw.x, raw.y);
		const route = this.handleDocumentPointer(event, this.pointerGestureActive());
		if (route !== "host") {
			this.stopScrollbarHover();
			if (route === "selection") this.handleSelectionMouseEvent(raw, false, true);
			return;
		}

		if (this.mouseCapture || this.mousePressTarget) {
			const target = this.mouseCapture ?? this.mousePressTarget!;
			if (
				this.mousePressPoint &&
				(raw.y !== this.mousePressPoint.y || Math.abs(raw.x - this.mousePressPoint.x) > 1)
			) {
				this.mousePressMoved = true;
				this.lastComponentClick = undefined;
			}
			let render = false;
			const targetResult = this.dispatchMouseToTarget(event, target);
			if (targetResult) render = this.applyMouseDispatchResult(event, targetResult);
			if (raw.release) {
				if (
					!this.mousePressMoved &&
					this.mousePressPoint !== undefined &&
					raw.y === this.mousePressPoint.y &&
					Math.abs(raw.x - this.mousePressPoint.x) <= 1 &&
					!this[clickCancelledSymbol]()
				) {
					const clickX = this.mousePressPoint.x;
					const clickY = this.mousePressPoint.y;
					const clickEvent = this.createMouseEvent("click", raw.button, clickX, clickY, {
						clickCount: this.getComponentClickCount(target, clickX, clickY),
					});
					const clickResult = this.dispatchMouseToTarget(clickEvent, target);
					if (clickResult) render = this.applyMouseDispatchResult(clickEvent, clickResult) || render;
				}
				this.clearComponentMouseGesture();
			}
			if (render) this.requestRender();
			return;
		}

		if (this.handleSearchMouseEvent(raw)) return;

		const overlay = this.dispatchMouseToOverlay(event);
		if (!overlay.hit) {
			if (this.handleScrollToEndIndicatorMouseEvent(raw)) return;
			const scrollbarHandled = this.handleScrollbarMouseEvent(raw);
			if (!this.scrollbarDrag) this.updateScrollbarHover(raw.x, raw.y);
			if (scrollbarHandled) return;
		} else {
			this.stopScrollbarHover();
		}

		const result = overlay.result ?? (overlay.hit ? undefined : this.dispatchMouseToLayout(event));
		if (result) {
			const render = this.applyMouseDispatchResult(event, result);
			if (type === "press") {
				this.clearTextSelection();
				this.mousePressTarget = result.target;
				this.mousePressPoint = { x: raw.x, y: raw.y };
				this.mousePressMoved = false;
			}
			if (render) this.requestRender();
			return;
		}

		if (this.handleRightClickPaste(raw)) return;
		this.handleSelectionMouseEvent(raw, overlay.hit);
	}

	private handleWheelEvent(wheelEvent: WheelEvent): void {
		if (this.takeWheel(wheelEvent)) return;
		const lines = this.wheelScroll.next(wheelEvent.direction, performance.now());
		// SGR mouse button codes use bit 3 (value 8) for the Alt modifier.
		const wheelDelta =
			wheelEvent.direction * ((wheelEvent.button & 8) !== 0 ? lines * ALT_WHEEL_SCROLL_MULTIPLIER : lines);
		const event = this.createMouseEvent("wheel", wheelEvent.button, wheelEvent.x, wheelEvent.y, { wheelDelta });
		if (this.handleDocumentPointer(event, this.pointerGestureActive()) !== "host") {
			this.stopScrollbarHover();
			return;
		}
		const overlay = this.dispatchMouseToOverlay(event);
		const result = overlay.result ?? (overlay.hit ? undefined : this.dispatchMouseToLayout(event));
		if (result) {
			if (this.applyMouseDispatchResult(event, result)) this.requestRender();
			return;
		}
		this.routeWheel(wheelEvent, wheelDelta);
	}

	private parseWheelEvent(data: string): WheelEvent | undefined {
		const sgr = /^\x1b\[<(\d+);(\d+);(\d+)[Mm]$/.exec(data);
		if (sgr) {
			const button = Number.parseInt(sgr[1]!, 10);
			if ((button & 64) === 0) return undefined;
			return decodeWheel(button, Number.parseInt(sgr[2]!, 10) - 1, Number.parseInt(sgr[3]!, 10) - 1);
		}
		if (data.length === 6 && data.startsWith("\x1b[M")) {
			const button = data.charCodeAt(3) - 32;
			if ((button & 64) === 0) return undefined;
			return decodeWheel(button, data.charCodeAt(4) - 33, data.charCodeAt(5) - 33);
		}
		return undefined;
	}

	/**
	 * Routes sideways wheel steps and Shift+wheel over sideways views before vertical scrolling, feeding edge-clamped
	 * sideways steps through `WheelAxisLock` because terminals keep emitting trackpad drift against `scrollLeft` bounds.
	 */
	private takeWheel(wheel: WheelEvent): boolean {
		const canScrollSideways = this[canScrollSidewaysSymbol];
		const scrollSideways = this[scrollSidewaysSymbol];
		if (!canScrollSideways || !scrollSideways) return wheel.sideways;
		const hasSideways = canScrollSideways.call(this, wheel.x, wheel.y);
		const shiftTurn = !wheel.sideways && (wheel.button & 4) !== 0 && hasSideways;
		const now = performance.now();
		if (!shiftTurn) {
			const canMove = wheel.sideways
				? hasSideways && canScrollSideways.call(this, wheel.x, wheel.y, wheel.direction)
				: true;
			if (!this.wheelAxisLock.accepts(wheel.sideways, now, hasSideways, canMove)) return true;
			if (!wheel.sideways) return false;
		}
		// The sideways wheel reports a column of travel at a time, and the wheel up and down a row, which is about as tall
		// as two columns are wide.
		const columns = this.sidewaysWheelScroll.next(wheel.direction, now) * (wheel.sideways ? 1 : 2);
		const deltaX = wheel.direction * ((wheel.button & 8) !== 0 ? columns * ALT_WHEEL_SCROLL_MULTIPLIER : columns);
		const event = this.createMouseEvent("wheel", wheel.button, wheel.x, wheel.y);
		if (scrollSideways.call(this, event, deltaX, this.pointerGestureActive()) !== "host") this.stopScrollbarHover();
		return true;
	}

	private routeWheel(event: WheelEvent, delta: number): void {
		let remaining = delta;
		let scrolled: ScrollView | undefined;
		const scroll = (scrollView: ScrollView): void => {
			const before = remaining;
			remaining = scrollView.scrollBy(before);
			if (remaining !== before) scrolled = scrollView;
		};
		let scrollViews = this.currentLayout ? getScrollViewsAt(this.currentLayout, event.x, event.y) : [];
		const latched = this.latchedScrollView(event.x, event.y, delta);
		if (latched) {
			const index = scrollViews.indexOf(latched);
			scrollViews = index < 0 ? [latched] : scrollViews.slice(index);
		}
		const seen = new Set<ScrollView>();
		for (const scrollView of scrollViews) {
			seen.add(scrollView);
			scroll(scrollView);
			if (remaining === 0) break;
			if (scrollView.overscroll === "contain") {
				remaining = 0;
				break;
			}
		}
		const primary = this.getPrimaryScrollView();
		if (remaining !== 0 && !seen.has(primary)) scroll(primary);
		this.wheelGesture = scrolled && {
			scrollView: scrolled,
			direction: Math.sign(delta),
			x: event.x,
			y: event.y,
			time: performance.now(),
		};
		this.updateScrollbarHover(event.x, event.y);
		// Scrolling moves the viewport only. Reusing the previous component output keeps a wheel
		// frame O(viewport); re-rendering a long transcript on every wheel event saturated a core.
		this.requestViewRender();
	}

	/**
	 * The scroll view that a turn of the wheel at the cell goes on scrolling, as the view did for the turn right before,
	 * though another view slid under the pointer since. Undefined once the view is off the screen or at its end.
	 */
	protected latchedScrollView(x: number, y: number, delta: number): ScrollView | undefined {
		const gesture = this.wheelGesture;
		if (!gesture || !this.currentLayout || performance.now() - gesture.time > WHEEL_GESTURE_MS) return undefined;
		if (gesture.x !== x || gesture.y !== y || gesture.direction !== Math.sign(delta)) return undefined;
		const { scrollView } = gesture;
		const box = getScrollViewBox(this.currentLayout, scrollView);
		if (!box || box.clip.width <= 0 || box.clip.height <= 0) return undefined;
		const contentHeight = box.children[0]?.rect.height ?? box.scrollContentLines?.().length ?? 0;
		const canScroll =
			delta < 0 ? scrollView.scrollTop > 0 : scrollView.scrollTop < contentHeight - scrollView.viewportHeight;
		return canScroll ? scrollView : undefined;
	}

	/**
	 * Lets a host with a document of its own take a pointer event before the components do, and returns where the event
	 * goes then. `hostBusy` tells that a press, a drag or a selection is going on.
	 */
	protected handleDocumentPointer(_event: TuiMouseEvent, _hostBusy: boolean): PointerRoute {
		return "host";
	}

	/**
	 * @internal Whether the cell is over a view of the document that can scroll sideways, and still has room in
	 * `direction` when given. Only TuiDomScreen has it.
	 */
	[canScrollSidewaysSymbol]?(x: number, y: number, direction?: -1 | 1): boolean;

	/**
	 * @internal Scrolls the document sideways by a turn of the wheel `deltaX` columns across, at the cell of `event`, and
	 * returns where the event went. Only TuiDomScreen has it.
	 */
	[scrollSidewaysSymbol]?(event: TuiMouseEvent, deltaX: number, hostBusy: boolean): PointerRoute;

	/** Called when the terminal loses focus, so the pointer is no longer over the screen. */
	protected pointerLeftTerminal(): void {}

	protected afterPointerEvent(): void {}

	protected get draggingScrollbar(): boolean {
		return this.scrollbarDrag !== undefined;
	}

	protected get insideMultiplexer(): boolean {
		return this.modes.insideMultiplexer;
	}

	/**
	 * Runs `scroll`, which scrolls by a turn of the wheel at the cell. A held selection stays as it is, and its release
	 * extends it to the cell.
	 */
	protected scrollUnderPointer(_x: number, _y: number, scroll: () => void): void {
		scroll();
	}

	protected movesEndPresses(): boolean {
		return false;
	}

	/**
	 * @internal Whether a listener cancelled the click a host with a document of its own sent for the release being
	 * handled, so the release opens no link and sends the components no click.
	 */
	[clickCancelledSymbol](): boolean {
		return false;
	}

	private pointerGestureActive(): boolean {
		return (
			this.mouseCapture !== undefined ||
			this.mousePressTarget !== undefined ||
			this.scrollbarDrag !== undefined ||
			this.textSelection.pressing
		);
	}

	private parseSgrMouseEvent(data: string): SgrMouseEvent | undefined {
		const match = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(data);
		if (!match) return undefined;
		const button = Number.parseInt(match[1]!, 10);
		// Wheel reports have no release, so they must never start a press.
		if ((button & 64) !== 0) return undefined;
		return {
			button,
			x: Number.parseInt(match[2]!, 10) - 1,
			y: Number.parseInt(match[3]!, 10) - 1,
			release: match[4] === "m",
		};
	}

	private handleRightClickPaste(event: SgrMouseEvent): boolean {
		return !event.release && event.button === 2 && this.pasteOnRightClick();
	}

	/**
	 * Pastes the clipboard into the focused component for a press of the right button without modifiers, on Windows,
	 * in terminals that do not paste on a right click themselves. Returns whether it pasted.
	 */
	protected pasteOnRightClick(): boolean {
		if (!this.onRightClickPaste || process.platform !== "win32" || terminalPastesOnRightClick()) return false;
		try {
			this.onRightClickPaste();
		} catch {
			// Clipboard paste is best-effort.
		}
		return true;
	}

	private handleScrollToEndIndicatorMouseEvent(event: SgrMouseEvent): boolean {
		const rect = this.scrollToEndIndicatorRect;
		if (!rect || event.release || (event.button & 32) !== 0 || (event.button & 3) !== 0) return false;
		if (event.y !== rect.row || event.x < rect.column || event.x >= rect.column + rect.width) return false;
		this.scrollToBottom();
		return true;
	}

	private getScrollbarTargetAt(x: number, y: number, includeHiddenAuto = false): ScrollbarTarget | undefined {
		if (this.hasOverlay() || !this.currentLayout) return undefined;
		for (const scrollView of getScrollViewsAt(this.currentLayout, x, y)) {
			const box = getScrollViewBox(this.currentLayout, scrollView);
			const geometry = box ? getScrollbarGeometry(box, includeHiddenAuto) : undefined;
			if (
				geometry &&
				x === geometry.column &&
				y >= geometry.trackTop &&
				y < geometry.trackTop + geometry.trackHeight
			) {
				return { scrollView, geometry };
			}
		}
		return undefined;
	}

	private setScrollbarHover(scrollView: ScrollView | undefined): void {
		if (scrollView === this.scrollbarHover) return;
		this.scrollbarHover?.setScrollbarActive(false);
		this.scrollbarHover = scrollView;
		this.scrollbarHover?.setScrollbarActive(true);
	}

	private updateScrollbarHover(x: number, y: number): void {
		this.setScrollbarHover(this.getScrollbarTargetAt(x, y, true)?.scrollView);
	}

	private stopScrollbarHover(): void {
		this.setScrollbarHover(undefined);
	}

	private scrollScrollbarToPointer(
		scrollView: ScrollView,
		geometry: ScrollbarGeometry,
		pointerY: number,
		grabOffset: number,
	): void {
		const maxThumbOffset = geometry.trackHeight - geometry.thumbHeight;
		const thumbOffset = Math.max(0, Math.min(maxThumbOffset, pointerY - geometry.trackTop - grabOffset));
		const scrollTop = maxThumbOffset === 0 ? 0 : Math.round((thumbOffset / maxThumbOffset) * geometry.maxScrollTop);
		scrollView.scrollTo(scrollTop);
	}

	private handleScrollbarMouseEvent(event: SgrMouseEvent): boolean {
		if (this.scrollbarDrag) {
			if (event.release) {
				this.stopScrollbarDrag();
				return true;
			}
			const box = this.currentLayout
				? getScrollViewBox(this.currentLayout, this.scrollbarDrag.scrollView)
				: undefined;
			const geometry = box ? getScrollbarGeometry(box) : undefined;
			if (geometry) {
				this.scrollScrollbarToPointer(
					this.scrollbarDrag.scrollView,
					geometry,
					event.y,
					this.scrollbarDrag.grabOffset,
				);
			}
			return true;
		}

		if (event.release || (event.button & 32) !== 0 || (event.button & 3) !== 0) return false;
		const target = this.getScrollbarTargetAt(event.x, event.y);
		if (!target) return false;
		this.resetTextSelection();
		this.setScrollbarHover(target.scrollView);
		const onThumb =
			event.y >= target.geometry.thumbTop && event.y < target.geometry.thumbTop + target.geometry.thumbHeight;
		const grabOffset = onThumb ? event.y - target.geometry.thumbTop : Math.floor(target.geometry.thumbHeight / 2);
		if (!onThumb) this.scrollScrollbarToPointer(target.scrollView, target.geometry, event.y, grabOffset);
		this.scrollbarDrag = {
			scrollView: target.scrollView,
			grabOffset,
		};
		return true;
	}

	private stopScrollbarDrag(): void {
		this.scrollbarDrag = undefined;
	}

	private updateSelectionAutoScroll(event: SgrMouseEvent): void {
		const scrollView = this.textSelection.scrollView;
		if (!scrollView || !this.currentLayout) {
			this.stopSelectionAutoScroll();
			return;
		}
		const box = getScrollViewBox(this.currentLayout, scrollView);
		if (!box || box.rect.height <= 0 || box.clip.height <= 0) {
			this.stopSelectionAutoScroll();
			return;
		}
		const visibleTop = Math.max(0, box.rect.y, box.clip.y);
		const visibleBottom = Math.min(
			this.terminal.rows - 1,
			box.rect.y + box.rect.height - 1,
			box.clip.y + box.clip.height - 1,
		);
		this.selectionDragPointer = { x: event.x, y: event.y };
		this.selectionAutoScrollDirection = event.y <= visibleTop ? -1 : event.y >= visibleBottom ? 1 : 0;
		if (this.selectionAutoScrollDirection === 0) {
			this.stopSelectionAutoScroll();
			return;
		}
		if (this.selectionAutoScrollTimer) return;
		this.selectionAutoScrollTimer = setInterval(() => this.autoScrollSelection(), 50);
		this.selectionAutoScrollTimer.unref();
	}

	private autoScrollSelection(): void {
		const scrollView = this.textSelection.scrollView;
		const pointer = this.selectionDragPointer;
		const direction = this.selectionAutoScrollDirection;
		if (!scrollView || !pointer || direction === 0) {
			this.stopSelectionAutoScroll();
			return;
		}
		const remaining = scrollView.scrollBy(direction);
		if (remaining === direction) {
			this.stopSelectionAutoScroll();
			return;
		}
		this.textSelection.extendAfterScroll(pointer.x, pointer.y, scrollView);
		// Selection is painted onto the screen after layout, so it needs no new component output.
		this.requestViewRender();
	}

	private stopSelectionAutoScroll(): void {
		if (this.selectionAutoScrollTimer) {
			clearInterval(this.selectionAutoScrollTimer);
			this.selectionAutoScrollTimer = undefined;
		}
		this.selectionAutoScrollDirection = 0;
		this.selectionDragPointer = undefined;
	}

	/** `inDocument` tells that the document took the event, so a click goes to its elements and to no component. */
	private handleSelectionMouseEvent(event: SgrMouseEvent, overOverlay: boolean, inDocument = false): void {
		const button = event.button & 3;
		if (button !== 0 && !(event.release && button === 3)) return;
		const selection = this.textSelection;
		if (event.release) {
			const release = selection.releaseAt(event.x, event.y);
			if (!release) return;
			this.stopSelectionAutoScroll();
			const clicked = !this[clickCancelledSymbol]();
			if (release.url && this.openUrl && clicked) {
				selection.clear();
				try {
					this.openUrl(release.url);
				} catch {
					// URL activation is best-effort.
				}
				this.requestRender();
				return;
			}
			if (release.click && !inDocument && clicked) {
				const clickEvent = this.createMouseEvent("click", event.button, event.x, event.y, {
					clickCount: release.clickCount,
				});
				const overlay = this.dispatchMouseToOverlay(clickEvent);
				const result = overlay.result ?? (overlay.hit ? undefined : this.dispatchMouseToLayout(clickEvent));
				if (result) {
					const render = this.applyMouseDispatchResult(clickEvent, result);
					this.clearTextSelection();
					if (render) this.requestRender();
					return;
				}
			}
			if (this.copyOnSelect && release.startedSelection) void this.copySelectionToClipboard();
			this.requestRender();
			return;
		}
		if ((event.button & 32) !== 0) {
			if (!selection.pressing) return;
			selection.dragTo(event.x, event.y);
			this.updateSelectionAutoScroll(event);
			this.requestRender();
			return;
		}
		this.stopSelectionAutoScroll();
		selection.pressAt(event.x, event.y, overOverlay);
		this.requestRender();
	}

	private releaseLostPress(): void {
		const release = this.textSelection.releaseLost();
		if (!release) return;
		this.stopSelectionAutoScroll();
		if (this.copyOnSelect && release.startedSelection) void this.copySelectionToClipboard();
		this.requestRender();
	}

	private async copySelectionToClipboard(): Promise<boolean> {
		const text = this.textSelection.text();
		if (!text) return false;
		return this.copyTextToClipboard(text);
	}

	protected async copyTextToClipboard(text: string): Promise<boolean> {
		// Prefer an injected clipboard implementation (native clipboard + platform tools with a
		// verified success path) when the host app provides one. A bare OSC 52 write can show
		// "Copied!" while leaving the system clipboard untouched (e.g. macOS Terminal.app, tmux
		// without OSC 52 clipboard passthrough), so only report success when it actually copies.
		if (this.copySelection) {
			const result = await this.copySelection(text);
			const ok = result === true;
			const { copied, copyFailed } = this.labels();
			this.flash(
				ok ? copied : typeof result === "string" ? result : copyFailed,
				ok ? undefined : COPY_ERROR_FLASH_DURATION_MS,
			);
			return ok;
		}
		this.terminal.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
		this.flash(this.labels().copied);
		return true;
	}

	private applySearchTextHighlight(text: string, current: boolean): string {
		const style = current ? this.searchCurrentMatchStyle : this.searchMatchStyle;
		let result = "";
		let plainStart = 0;
		let index = 0;
		while (index < text.length) {
			const ansi = extractAnsiCode(text, index);
			if (!ansi) {
				index += 1;
				continue;
			}
			if (index > plainStart) result += style(text.slice(plainStart, index));
			result += ansi.code;
			index += ansi.length;
			plainStart = index;
		}
		if (plainStart < text.length) result += style(text.slice(plainStart));
		return result;
	}

	private getSearchHighlights(
		content: readonly string[],
		layout: LayoutFrame,
	): ReadonlyMap<number, readonly SearchHighlightRange[]> {
		const search = this.activeSearch;
		if (!search || search.selectedIndex < 0 || search.matches.length === 0) return NO_SEARCH_HIGHLIGHTS;
		const scrollView = layout.primaryScrollView ?? this.implicitScrollView;
		const box = getScrollViewBox(layout, scrollView);
		if (!box) return NO_SEARCH_HIGHLIGHTS;

		const rangesByRow = new Map<number, SearchHighlightRange[]>();
		const scrollbarColumn = getScrollbarGeometry(box)?.column;
		const minRow = Math.max(0, box.rect.y, box.clip.y);
		const maxRow = Math.min(content.length, box.rect.y + box.rect.height, box.clip.y + box.clip.height);
		const minColumn = Math.max(0, box.rect.x, box.clip.x);
		const maxColumn = Math.min(
			this.terminal.columns,
			box.rect.x + box.rect.width,
			box.clip.x + box.clip.width,
			scrollbarColumn ?? Number.POSITIVE_INFINITY,
		);
		const minContentRow = scrollView.scrollTop + minRow - box.rect.y;
		const maxContentRow = scrollView.scrollTop + maxRow - box.rect.y - 1;
		let low = 0;
		let high = search.matches.length;
		while (low < high) {
			const middle = low + Math.floor((high - low) / 2);
			const match = search.matches[middle]!;
			const lastRow = match.segments[match.segments.length - 1]?.row ?? -1;
			if (lastRow < minContentRow) low = middle + 1;
			else high = middle;
		}
		for (let matchIndex = low; matchIndex < search.matches.length; matchIndex++) {
			const match = search.matches[matchIndex]!;
			if ((match.segments[0]?.row ?? 0) > maxContentRow) break;
			for (const segment of match.segments) {
				const row = box.rect.y + segment.row - scrollView.scrollTop;
				if (row < minRow || row >= maxRow) continue;
				const startCol = Math.max(minColumn, box.rect.x + segment.startCol);
				const endCol = Math.min(maxColumn, box.rect.x + segment.endCol);
				if (endCol <= startCol) continue;
				const ranges = rangesByRow.get(row) ?? [];
				ranges.push({ startCol, endCol, current: matchIndex === search.selectedIndex });
				rangesByRow.set(row, ranges);
			}
		}
		return rangesByRow;
	}

	private highlightSearchMatches(
		content: readonly string[],
		highlights: ReadonlyMap<number, readonly SearchHighlightRange[]>,
		contentOffset: number,
	): string[] {
		const result = [...content];
		for (const [screenRow, ranges] of highlights) {
			const row = screenRow + contentOffset;
			let line = result[row] ?? "";
			const lineWidth = visibleWidth(line);
			for (const range of ranges.toSorted((a, b) => b.startCol - a.startCol)) {
				const startCol = Math.min(range.startCol, lineWidth);
				const endCol = Math.min(range.endCol, lineWidth);
				if (endCol <= startCol) continue;
				const before = sliceByColumn(line, 0, startCol, true);
				const highlighted = sliceByColumn(line, startCol, endCol - startCol, true);
				const after = sliceByColumn(line, endCol, Math.max(0, lineWidth - endCol), true);
				line = `${before}${this.applySearchTextHighlight(highlighted, range.current)}${after}`;
			}
			result[row] = line;
		}
		return result;
	}

	private applySelectionHighlight(text: string): string {
		let result = "\x1b[7m";
		let index = 0;
		while (index < text.length) {
			const ansi = extractAnsiCode(text, index);
			if (!ansi) {
				result += text[index];
				index += 1;
				continue;
			}
			result += ansi.code;
			if (ansi.code.endsWith("m")) result += "\x1b[7m";
			index += ansi.length;
		}
		return `${result}\x1b[27m`;
	}

	private highlightSelection(screen: string[], selection: ScreenSelection | undefined): string[] {
		if (!selection) return screen;
		return screen.map((line, row) => {
			if (
				row < selection.firstRow ||
				row >= selection.endRow ||
				row < selection.start.row ||
				row > selection.end.row ||
				isImageLine(line)
			) {
				return line;
			}
			const lineWidth = visibleWidth(line);
			const columns = selectionColumns(
				row,
				selection,
				lineWidth,
				(column) => getGraphemeCellRange(line, column),
				selection.firstColumn,
				selection.endColumn,
			);
			if (columns.end <= columns.start) return line;
			const before = sliceByColumn(line, 0, columns.start, true);
			const selected = sliceByColumn(line, columns.start, columns.end - columns.start, true);
			const after = sliceByColumn(line, columns.end, Math.max(0, lineWidth - columns.end), true);
			return `${before}${this.applySelectionHighlight(selected)}${after}`;
		});
	}

	private isMouseSequence(data: string): boolean {
		return /^\x1b\[<\d+;\d+;\d+[Mm]$/.test(data) || (data.length === 6 && data.startsWith("\x1b[M"));
	}

	private layoutScrollToEndIndicator(content: readonly string[], layout: LayoutFrame): ScreenPatch | undefined {
		this.scrollToEndIndicatorRect = undefined;
		const scrollView = layout.primaryScrollView ?? this.implicitScrollView;
		if (!this.scrollToEndIndicator || !scrollView.followEnd || scrollView.isFollowingEnd) return undefined;
		const box = getScrollViewBox(layout, scrollView);
		const clip = box?.clip;
		if (!clip || clip.width <= 0 || clip.height <= 0) return undefined;
		const row = clip.y + clip.height - 1;
		if (row >= content.length || isImageLine(content[row] ?? "")) return undefined;
		const scrollbarColumn = box ? getScrollbarGeometry(box)?.column : undefined;
		const label = truncateToWidth(this.scrollToEndIndicator(), clip.width, "");
		const labelWidth = visibleWidth(label);
		const column = clip.x + Math.floor((clip.width - labelWidth) / 2);
		const rightEdge = scrollbarColumn ?? clip.x + clip.width;
		const availableWidth = Math.max(0, rightEdge - column);
		const text = truncateToWidth(label, availableWidth, "");
		const textWidth = visibleWidth(text);
		if (textWidth === 0) return undefined;
		this.scrollToEndIndicatorRect = { row, column, width: textWidth };
		return { row, col: column, width: textWidth, lines: [text] };
	}

	private layoutFlashes(width: number, height: number): ScreenPatch[] {
		const patches: ScreenPatch[] = [];
		const lines = this.flashes.render(width).slice(-height);
		for (let row = 0; row < lines.length; row++) {
			const line = lines[row]!;
			const flashWidth = visibleWidth(line);
			if (flashWidth > 0) patches.push({ row, col: width - flashWidth, width: flashWidth, lines: [line] });
		}
		return patches;
	}

	private layoutScreenFrame(layout: LayoutFrame, width: number, height: number): ScreenFrame {
		// Resolve fake cursors before highlighting and compositing, which only track SGR codes
		const content = this.resolveFakeCursors(layout.lines.map((line) => line.replace(OSC133_ZONE_PREFIX, "")));
		const searchHighlights = this.getSearchHighlights(content, layout);
		const indicator = this.layoutScrollToEndIndicator(content, layout);
		const overlays = this.layoutOverlays(width, height);
		const contentOffset = overlayViewportStart(content.length, overlays, height);
		const highlightsOnScreen = new Map<number, readonly SearchHighlightRange[]>();
		for (const [row, ranges] of searchHighlights) {
			if (row >= contentOffset && !isImageLine(content[row]!)) highlightsOnScreen.set(row - contentOffset, ranges);
		}
		return {
			layout,
			width,
			height,
			content,
			contentOffset,
			searchHighlights: highlightsOnScreen,
			scrollToEndIndicator:
				indicator && indicator.row >= contentOffset ? { ...indicator, row: indicator.row - contentOffset } : undefined,
			overlays,
			selection: this.screenSelection(layout, height),
			flashes: this.layoutFlashes(width, height),
		};
	}

	protected composeScreen(frame: ScreenFrame, content: readonly string[]): string[] {
		const { width, height, contentOffset } = frame;
		let screen = this.highlightSearchMatches(content, frame.searchHighlights, contentOffset);
		const indicator = frame.scrollToEndIndicator;
		if (indicator) {
			const row = indicator.row + contentOffset;
			screen[row] = compositeTuiLine(screen[row] ?? "", indicator.lines[0]!, indicator.col, indicator.width, width);
		}
		if (frame.overlays.length > 0) screen = compositeOverlayPatches(screen, frame.overlays, width, height);
		if (screen.length > height) screen = screen.slice(screen.length - height);
		screen = this.highlightSelection(screen, frame.selection);
		for (const flash of frame.flashes) {
			screen[flash.row] = compositeTuiLine(screen[flash.row] ?? "", flash.lines[0]!, flash.col, flash.width, width);
		}
		return screen;
	}

	protected finishScreen(
		screen: string[],
		width: number,
		height: number,
	): { lines: string[]; cursor: { row: number; col: number } | null } {
		const cursor = this.extractCursorPosition(screen, height);
		const lines = this.applyLineResets(screen).map((line) => {
			if (isImageLine(line) || visibleWidth(line) <= width) return line;
			return sliceByColumn(line, 0, width, true) + SEGMENT_RESET;
		});
		return { lines, cursor };
	}

	protected abstract layoutFrame(
		root: Component,
		width: number,
		height: number,
		reusableOutput: LayoutRenderCache | undefined,
	): LayoutFrame;

	protected abstract drawFrame(frame: ScreenFrame): void;

	protected abstract readonly textSelection: TextSelection<unknown>;

	protected screenSelection(_layout: LayoutFrame, _height: number): ScreenSelection | undefined {
		return undefined;
	}

	protected createScreenRowModel(lines: () => readonly string[]): ScreenSelectionModel {
		return new ScreenSelectionModel({
			terminal: this.terminal,
			layout: () => this.currentLayout,
			lines,
			hasOverlay: () => this.hasOverlay(),
		});
	}

	protected override doRender(): void {
		if (this.stopped || !this.modes.active) return;
		const width = Math.max(1, this.terminal.columns);
		const height = Math.max(1, this.terminal.rows);
		const revealSelection = this.activeSearch !== undefined && this.activeSearch.selectionMode !== "retain";
		let passReusableOutput = this.contentChanged ? undefined : this.currentLayout?.renderCache;
		this.contentChanged = false;
		const nextLayout = this.layoutEffects.settle({
			layout: (pass) => {
				const root = this.layoutRoot ?? this.implicitScrollView;
				let layout = this.layoutFrame(root, width, height, passReusableOutput);
				const scrolled = this.refreshSearch(layout, { retainIndex: pass > 0, revealSelection });
				if (this.activeSearch?.box?.update?.() || scrolled) {
					layout = this.layoutFrame(root, width, height, layout.renderCache);
				}
				if (pass > 0) this.textSelection.afterEffects(layout);
				return layout;
			},
			beforeEffects: (layout) => {
				this.currentLayout = layout;
				this.textSelection.beforeEffects(layout);
			},
			beforeNextPass: (layout, force, contentChanged) => {
				if (force) this.resetRenderState();
				passReusableOutput = contentChanged || this.contentChanged ? undefined : layout.renderCache;
				this.contentChanged = false;
			},
		});
		this.textSelection.clearEffects();
		this.textSelection.dropDetached();
		this.drawFrame(this.layoutScreenFrame(nextLayout, width, height));
		this.currentLayout = nextLayout;
	}
}

/** Alternate-screen TUI with a scrollable, application-owned viewport, written as lines of text. */
export class TuiAltScreen extends AltScreenTuiBase {
	private previousScreen: string[] = [];
	private previousScreenWidth = 0;
	private previousScreenHeight = 0;
	/** The cursor sequence of the last frame, or undefined once something else may have moved or hidden the cursor. */
	private previousCursor: string | undefined;
	private readonly screenRows = this.createScreenRowModel(() => this.previousScreen);
	protected override readonly textSelection = new TextSelection(this.screenRows);

	/** The lines of the last rendered frame, one per terminal row, as written to the terminal. */
	getScreenLines(): string[] {
		return [...this.previousScreen];
	}

	protected override resetRenderState(): void {
		super.resetRenderState();
		this.previousScreen = [];
		this.previousScreenWidth = 0;
		this.previousScreenHeight = 0;
	}

	protected override hideTerminalCursor(): void {
		super.hideTerminalCursor();
		this.previousCursor = undefined;
	}

	protected override layoutFrame(
		root: Component,
		width: number,
		height: number,
		reusableOutput: LayoutRenderCache | undefined,
	): LayoutFrame {
		return renderLayoutFrame(root, width, height, () => this.requestViewRender(), reusableOutput);
	}

	protected override screenSelection(layout: LayoutFrame, height: number): ScreenSelection | undefined {
		const range = this.textSelection.range();
		return range && this.screenRows.onScreen(range, layout, height);
	}

	protected override drawFrame(frame: ScreenFrame): void {
		const { width, height } = frame;
		const { lines: screen, cursor } = this.finishScreen(this.composeScreen(frame, frame.content), width, height);
		const fullRedraw =
			this.previousScreen.length === 0 ||
			this.previousScreenWidth !== width ||
			this.previousScreenHeight !== height ||
			this.sawWidthResize ||
			this.sawHeightResize;
		if (fullRedraw) this.fullRedrawCount += 1;
		const changed = screen.map((line, row) => line !== this.previousScreen[row]);
		const images = this.prepareImageFrame(screen, this.previousScreen, fullRedraw, {
			any: changed.includes(true),
			has: (row) => changed[row]!,
		});

		let content = images.before;
		let lastImages = "";
		for (let row = 0; row < height; row++) {
			if (!images.rewriteRows && screen[row] === this.previousScreen[row]) continue;
			const line = images.lines[row] ?? "";
			const start = `\x1b[${row + 1};1H`;
			// Written over the old row, which stays on screen until then: erasing it first would show as a blank row on a
			// terminal without synchronized output. The rest of the row is erased before an image is drawn on it.
			const text = isImageLine(line) ? textOfImageLine(line) : line;
			content += start + text + (visibleWidth(text) < width ? CLEAR_TO_LINE_END : "");
			if (!isImageLine(line)) continue;
			if (images.drawImagesLast) lastImages += start + line;
			else content += start + line;
		}
		content += lastImages;

		let cursorSequence = "\x1b[?25l";
		if (cursor) {
			const position = `\x1b[${cursor.row + 1};${Math.min(width, cursor.col) + 1}H`;
			cursorSequence = position + (this.getShowHardwareCursor() ? "\x1b[?25h" : "\x1b[?25l");
		}
		if (content !== "" || cursorSequence !== this.previousCursor) {
			this.terminal.write(BEGIN_SYNCHRONIZED_OUTPUT + content + cursorSequence + END_SYNCHRONIZED_OUTPUT);
		}

		this.previousCursor = cursorSequence;
		this.previousScreen = screen;
		this.previousScreenWidth = width;
		this.previousScreenHeight = height;
		this.forgetResizes();
	}
}

/** The text of a line with an image, without its styles; none when the line moves the cursor to place the image. */
function textOfImageLine(line: string): string {
	const text = stripTerminalSequences(line);
	return text.includes("\x1b") ? "" : text;
}
