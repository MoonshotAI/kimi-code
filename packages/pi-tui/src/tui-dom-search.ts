import {
	type AltScreenSearchComponent,
	type AltScreenSearchMatch,
	type AltScreenSearchResult,
	findSearchCorpusMatches,
	normalizeQuery,
	type SearchCorpus,
	SearchCorpusBuilder,
	type SearchSourceSpan,
	scanSearchLine,
} from "./alt-screen-search.ts";
import { AnsiComponentElement, renderedSymbol } from "./dom/ansi-component-element.ts";
import { CellAttr } from "./dom/cell-buffer.ts";
import { forEachVisibleChild, type TuiDocument } from "./dom/document.ts";
import {
	Box,
	bordersOf,
	canFocusElement,
	captureFocusSnapshot,
	type Element,
	EMPTY_RECT,
	hooksSymbol,
	hostOf,
	invalidateLayout,
	layoutSymbol,
	nearestTopLayerOf,
	type Rect,
	restoreFocusSnapshot,
	retargetTopLayerFocus,
	rootOf,
	type SavedFocus,
	ScrollView,
	type TopLayerHooks,
	topLayerOf,
} from "./dom/element.ts";
import type { TuiPointerEvent } from "./dom/events.ts";
import type { HighlightRange } from "./dom/highlight.ts";
import { Image } from "./dom/image.ts";
import { canvasHooksOf, clearLayout, intersect } from "./dom/layout.ts";
import { selectableText, TextBlock, textChangesOf, withTemporaryText } from "./dom/text.ts";
import { Input } from "./dom/text-control.ts";
import { type VirtualSearchAccess, virtualListSearchSymbol } from "./dom/virtual-list.ts";
import type { LayoutBox } from "./layout.ts";
import type { SearchIndex } from "./tui-alt-screen.ts";
import { stripTerminalSequences } from "./utils.ts";

const TEXT = 0;
const SPACE = 1;
const BARRIER = 2;

/** Something an element shows on a row, from `col` to `endCol`. */
interface Fragment {
	readonly kind: typeof TEXT | typeof SPACE | typeof BARRIER;
	readonly col: number;
	readonly endCol: number;
	readonly text: string;
	readonly linear: boolean;
	/** Where the text starts in the text of a TextBlock, as a UTF-16 offset; -1 in other elements. */
	readonly offset: number;
}

/** The fragments of a row, in the order of their columns. */
type RowFragments = readonly Fragment[];

/**
 * What an element shows, read from the state that `source` and `version` stand for, at a size and with a part of it
 * cut off. A frame that finds the same state, size and cut reuses it rather than reading the element again.
 */
interface Reading {
	readonly element: Element;
	/** The index of the first line a legacy component shows, or 0 for an image; -1 for other elements. */
	readonly line: number;
	source: unknown;
	readonly version: unknown;
	readonly width: number;
	readonly height: number;
	readonly shown: Rect;
	/** The fragments on each row, from the element's top left corner. */
	readonly rows: readonly (RowFragments | undefined)[];
	/** The fragments of each line a legacy component shows, which a reading of its next lines reuses. */
	lines?: ReadonlyMap<string, RowFragments>;
	virtualItem?: number;
	mountedVirtualItem?: number;
}

/** Taller than any content, so that every child of the scroll view counts as visible. */
const ALL_ROWS = 0x3fffffff;

const PRINTABLE = /^[\x21-\x7e]$/;
const WHITESPACE = /^\s+$/u;

function text(col: number, endCol: number, value: string, linear: boolean, offset = -1): Fragment {
	return { kind: TEXT, col, endCol, text: value, linear, offset };
}

function space(col: number): Fragment {
	return { kind: SPACE, col, endCol: col, text: "", linear: false, offset: -1 };
}

function barrier(col: number, endCol: number): Fragment {
	return { kind: BARRIER, col, endCol, text: "", linear: false, offset: -1 };
}

/** The elements of the content of a scroll view that show text or stop a match, with where they show it. */
class Walk {
	/** Each reading, followed by the column and row of the element in the content. */
	readonly placed: (Reading | number)[] = [];
	/** The scroll views in the content, with the row each one was scrolled to. */
	readonly scrollTops = new Map<ScrollView, number>();
	private readonly readings: WeakMap<Element, Reading>;

	constructor(readings: WeakMap<Element, Reading>) {
		this.readings = readings;
	}

	/** The reading of the element, when it was read from the same state at the same size and with the same cut. */
	current<T>(
		element: Element,
		source: T,
		version: unknown,
		rect: Rect,
		clip: Rect,
		sameSource?: (cached: T, source: T) => boolean,
	): Reading | undefined {
		const reading = this.readings.get(element);
		if (
			reading === undefined ||
			reading.version !== version ||
			reading.width !== rect.width ||
			reading.height !== rect.height ||
			reading.shown.x !== clip.x - rect.x ||
			reading.shown.y !== clip.y - rect.y ||
			reading.shown.width !== clip.width ||
			reading.shown.height !== clip.height
		) {
			return undefined;
		}
		if (reading.source !== source) {
			if (!sameSource?.(reading.source as T, source)) return undefined;
			reading.source = source;
		}
		return reading;
	}

	/** Keeps a reading of the element for the frames after. */
	read(
		element: Element,
		line: number,
		source: unknown,
		version: unknown,
		rect: Rect,
		shown: Rect,
		rows: Reading["rows"],
	): Reading {
		const reading: Reading = { element, line, source, version, width: rect.width, height: rect.height, shown, rows };
		this.readings.set(element, reading);
		return reading;
	}

	place(reading: Reading, rect: Rect): void {
		if (reading.rows.length > 0) this.placed.push(reading, rect.x, rect.y);
	}

	previous(element: Element): Reading | undefined {
		return this.readings.get(element);
	}
}

function shownPart(rect: Rect, clip: Rect): Rect {
	return { x: clip.x - rect.x, y: clip.y - rect.y, width: clip.width, height: clip.height };
}

function collect(element: Element, rect: Rect, clip: Rect, bound: Rect, walk: Walk): void {
	if (element instanceof Box) {
		if (element instanceof ScrollView) walk.scrollTops.set(element, element.scrollTop);
		const sides = bordersAround(element);
		if (sides !== 0) {
			const reading = walk.current(element, sides, 0, rect, clip);
			if (reading) walk.place(reading, rect);
			else {
				const shown = shownPart(rect, clip);
				walk.place(walk.read(element, -1, sides, 0, rect, shown, readBorders(sides, rect, shown)), rect);
			}
		}
		forEachVisibleChild(element, rect, clip, bound, collect, walk);
	} else if (element instanceof TextBlock) {
		const changes = textChangesOf(element);
		const reading = walk.current(element, changes, 0, rect, clip);
		if (reading) walk.place(reading, rect);
		else {
			const shown = shownPart(rect, clip);
			walk.place(walk.read(element, -1, changes, 0, rect, shown, readText(element, rect, shown)), rect);
		}
	} else if (element instanceof AnsiComponentElement) {
		const { lines, lineOffset } = element[renderedSymbol];
		const reading = walk.current(element, lines, lineOffset, rect, clip, sameLines);
		if (reading) walk.place(reading, rect);
		else {
			const shown = shownPart(rect, clip);
			const read = readLines(lines, lineOffset, shown, walk.previous(element));
			const fresh = walk.read(element, lineOffset, lines, lineOffset, rect, shown, read.rows);
			walk.place(Object.assign(fresh, { lines: read.lines }), rect);
		}
	} else if (element instanceof Image) {
		const alt = element.naturalWidth === 0 ? element.alt : "";
		const reading = walk.current(element, alt, 0, rect, clip);
		if (reading) walk.place(reading, rect);
		else {
			const shown = shownPart(rect, clip);
			const fragments = shown.y === 0 && alt ? readLine(stripTerminalSequences(alt), shown) : [];
			walk.place(walk.read(element, 0, alt, 0, rect, shown, fragments.length > 0 ? [fragments] : []), rect);
		}
	} else if (canvasHooksOf(element)) {
		const reading = walk.current(element, 0, 0, rect, clip);
		if (reading) walk.place(reading, rect);
		else {
			const shown = shownPart(rect, clip);
			const rows: RowFragments[] = [];
			const row = [barrier(shown.x, shown.x + shown.width)];
			for (let y = shown.y; y < shown.y + shown.height; y++) rows[y] = row;
			walk.place(walk.read(element, -1, 0, 0, rect, shown, rows), rect);
		}
	}
}

/** The sides the box draws a border on, one bit each: top, right, bottom and left. */
function bordersAround(box: Box): number {
	const { style } = box[layoutSymbol];
	if (
		style.borderStyle === undefined &&
		style.borderTopStyle === undefined &&
		style.borderRightStyle === undefined &&
		style.borderBottomStyle === undefined &&
		style.borderLeftStyle === undefined
	) {
		return 0;
	}
	const borders = bordersOf(style);
	return borders.top | (borders.right << 1) | (borders.bottom << 2) | (borders.left << 3);
}

function sameLines(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false;
	for (let index = 0; index < a.length; index++) {
		if (a[index] !== b[index]) return false;
	}
	return true;
}

/** The sides a box draws, which no match crosses. */
function readBorders(sides: number, rect: Rect, shown: Rect): RowFragments[] {
	const rows: RowFragments[] = [];
	const left = shown.x;
	const right = shown.x + shown.width;
	const across = [barrier(left, right)];
	const between = [
		...(sides & 8 && left === 0 ? [barrier(0, 1)] : []),
		...(sides & 2 && right === rect.width ? [barrier(rect.width - 1, rect.width)] : []),
	];
	for (let y = shown.y; y < shown.y + shown.height; y++) {
		if ((sides & 1 && y === 0) || (sides & 4 && y === rect.height - 1)) rows[y] = across;
		else if (between.length > 0) rows[y] = between;
	}
	return rows;
}

/**
 * The graphemes a TextBlock paints, where it paints them: graphemes without width paint nothing, and a block that cuts
 * its text with an ellipsis paints nothing after the cut, where the ellipsis stops a match.
 */
function readText(block: TextBlock, rect: Rect, shown: Rect): RowFragments[] {
	const rows: RowFragments[] = [];
	withTemporaryText(() => {
		const { layout } = selectableText(block, true);
		const source = layout.text;
		if (source === "") return;
		const ellipsis = block[layoutSymbol].style.textOverflow === "ellipsis";
		const right = shown.x + shown.width;
		const endLine = Math.min(layout.lines.length, shown.y + shown.height);
		for (let row = Math.max(0, shown.y); row < endLine; row++) {
			const line = layout.lines[row]!;
			const cut = ellipsis && line.width > rect.width ? rect.width - 1 : Number.POSITIVE_INFINITY;
			const fragments: Fragment[] = [];
			let x = 0;
			let runStart = -1;
			let runCol = 0;
			const endRun = (end: number): void => {
				if (runStart < 0) return;
				fragments.push(text(runCol, runCol + end - runStart, source.slice(runStart, end), true, runStart));
				runStart = -1;
			};
			for (let grapheme = layout.graphemeIndexAt(line.start); layout.graphemeStart(grapheme) < line.end; grapheme++) {
				const width = layout.graphemeWidth(grapheme);
				const start = layout.graphemeStart(grapheme);
				// A zero-width grapheme shows nothing and adds no text. It ends the run, as a run takes a column for
				// each offset.
				if (width === 0) {
					endRun(start);
					continue;
				}
				if (x + width > cut) {
					endRun(start);
					if (cut >= 0 && x >= shown.x && x < right) fragments.push(barrier(x, x + 1));
					break;
				}
				const end = layout.graphemeEnd(grapheme);
				const col = x;
				x += width;
				const visible = col >= shown.x && x <= right;
				const value = source.slice(start, end);
				if (visible && width === 1 && PRINTABLE.test(value)) {
					if (runStart < 0) {
						runStart = start;
						runCol = col;
					}
					continue;
				}
				endRun(start);
				if (visible && !WHITESPACE.test(value)) fragments.push(text(col, x, value, false, start));
			}
			endRun(line.end);
			if (fragments.length > 0) rows[row] = fragments;
		}
	});
	return rows;
}

/** The rows of a legacy component's lines that show, reusing what the reading before found for the same lines. */
function readLines(
	lines: readonly string[],
	lineOffset: number,
	shown: Rect,
	previous: Reading | undefined,
): { rows: RowFragments[]; lines: ReadonlyMap<string, RowFragments> } {
	const known = previous?.lines && previous.shown.x === shown.x && previous.shown.width === shown.width;
	const before = known ? previous.lines : undefined;
	const found = new Map<string, RowFragments>();
	const rows: RowFragments[] = [];
	for (let y = shown.y; y < shown.y + shown.height; y++) {
		const line = lines[lineOffset + y];
		if (!line) continue;
		let fragments = found.get(line) ?? before?.get(line);
		if (!fragments) fragments = readLine(stripTerminalSequences(line), shown);
		found.set(line, fragments);
		if (fragments.length > 0) rows[y] = fragments;
	}
	return { rows, lines: found };
}

/** The runs of text of a line without escape codes, cut to the columns that show. */
function readLine(line: string, shown: Rect): RowFragments {
	const fragments: Fragment[] = [];
	const left = shown.x;
	const right = shown.x + shown.width;
	scanSearchLine(line, {
		// Wider whitespace leaves a gap between two runs, which joins them with a space anyway.
		space: (column, width) => {
			if (width === 0) fragments.push(space(column));
		},
		text: (value, startCol, endCol, linear) => {
			if (startCol >= left && endCol <= right) {
				fragments.push(text(startCol, endCol, value, linear));
			} else if (linear && startCol < right && endCol > left) {
				const from = Math.max(startCol, left);
				const to = Math.min(endCol, right);
				fragments.push(text(from, to, value.slice(from - startCol, to - startCol), linear));
			}
		},
	});
	return fragments;
}

/** Where a span of the corpus comes from: a fragment on a row of an element. */
interface SpanSource {
	readonly reading: Reading;
	readonly row: number;
	readonly fragment: Fragment;
}

interface ElementCorpus extends SearchCorpus {
	/** The source of each span, at the same index. */
	readonly sources: readonly SpanSource[];
}

/**
 * Joins what the elements show into the text a search looks in, row by row and column by column, as TuiAltScreen
 * joins the lines a scroll view renders: whitespace and empty cells between two runs of text become one space.
 */
function buildCorpus(placed: readonly (Reading | number)[]): ElementCorpus {
	// For each row of the content, an entry for each element on it.
	const rows: RowEntry[][] = [];
	for (let index = 0; index < placed.length; index += 3) {
		const reading = placed[index] as Reading;
		const x = placed[index + 1] as number;
		const y = placed[index + 2] as number;
		reading.rows.forEach((fragments, row) => {
			if (fragments) (rows[y + row] ??= []).push({ x, fragments, reading, row });
		});
	}
	const corpus = new SearchCorpusBuilder();
	const sources: SpanSource[] = [];
	for (let row = 0; row < rows.length; row++) {
		const entries = rows[row];
		if (entries) addRow(corpus, sources, row, entries);
		corpus.space();
	}
	return { ...corpus.build(), sources };
}

/** The fragments an element shows on a row of the content, from column `x`. */
interface RowEntry {
	readonly x: number;
	readonly fragments: RowFragments;
	readonly reading: Reading;
	readonly row: number;
}

function addRow(corpus: SearchCorpusBuilder, sources: SpanSource[], row: number, entries: readonly RowEntry[]): void {
	if (!inColumnOrder(entries)) {
		entries = entries
			.flatMap((entry) => entry.fragments.map((fragment) => ({ ...entry, fragments: [fragment] })))
			.sort((a, b) => a.x + a.fragments[0]!.col - (b.x + b.fragments[0]!.col));
	}
	let column = 0;
	for (const { x, fragments, reading, row: elementRow } of entries) {
		for (const fragment of fragments) {
			const col = x + fragment.col;
			const endCol = x + fragment.endCol;
			if (fragment.kind === BARRIER) corpus.barrier();
			else if (fragment.kind === SPACE || col > column) corpus.space();
			if (fragment.kind === TEXT) {
				corpus.text(fragment.text, row, col, endCol, fragment.linear);
				sources.push({ reading, row: elementRow, fragment });
			}
			column = Math.max(column, endCol);
		}
	}
}

/** Whether the elements on a row each show their fragments after those of the element before. */
function inColumnOrder(entries: readonly RowEntry[]): boolean {
	for (let index = 1; index < entries.length; index++) {
		const before = entries[index - 1]!;
		const after = entries[index]!;
		if (after.x + after.fragments[0]!.col < before.x + before.fragments[before.fragments.length - 1]!.endCol) {
			return false;
		}
	}
	return true;
}

/** The text of an element that a match takes: the part from `start` to `end` of the corpus text of a span. */
function rangeOf(source: SpanSource, span: SearchSourceSpan, start: number, end: number): HighlightRange {
	const { reading, row, fragment } = source;
	const from = fragment.linear ? start - span.textStart : 0;
	const to = fragment.linear ? end - span.textStart : fragment.text.length;
	if (reading.line < 0) return { line: -1, start: fragment.offset + from, end: fragment.offset + to, attrs: 0 };
	const endCol = fragment.linear ? fragment.col + to : fragment.endCol;
	return { line: reading.line + row, start: fragment.col + from, end: endCol, attrs: 0 };
}

interface VirtualSearchCachedPayload {
	readonly rows: readonly (RowFragments | undefined)[];
	reading?: Reading;
}

interface VirtualMatchSlice {
	readonly match: number;
	readonly localRow: number;
	readonly startCol: number;
	readonly endCol: number;
}

function virtualSearchOf(scroller: ScrollView): VirtualSearchAccess | undefined {
	return virtualListSearchSymbol in scroller
		? (scroller as ScrollView & { readonly [virtualListSearchSymbol]: VirtualSearchAccess })[virtualListSearchSymbol]
		: undefined;
}

function flattenItemRows(
	placed: readonly (Reading | number)[],
	originX: number,
	originY: number,
): (RowFragments | undefined)[] {
	const byRow: RowEntry[][] = [];
	for (let index = 0; index < placed.length; index += 3) {
		const reading = placed[index] as Reading;
		const x = (placed[index + 1] as number) - originX;
		const y = (placed[index + 2] as number) - originY;
		reading.rows.forEach((fragments, row) => {
			if (fragments && y + row >= 0) (byRow[y + row] ??= []).push({ x, fragments, reading, row });
		});
	}
	const compact: (RowFragments | undefined)[] = [];
	for (let row = 0; row < byRow.length; row++) {
		let entries = byRow[row];
		if (!entries) continue;
		if (!inColumnOrder(entries)) {
			entries = entries
				.flatMap((entry) => entry.fragments.map((fragment) => ({ ...entry, fragments: [fragment] })))
				.sort((a, b) => a.x + a.fragments[0]!.col - (b.x + b.fragments[0]!.col));
		}
		const flat: Fragment[] = [];
		for (const { x, fragments } of entries) {
			for (const fragment of fragments) {
				flat.push({
					kind: fragment.kind,
					col: x + fragment.col,
					endCol: x + fragment.endCol,
					text: fragment.text,
					linear: fragment.linear,
					offset: -1,
				});
			}
		}
		if (flat.length > 0) compact[row] = flat;
	}
	return compact;
}

function appendMatchRange(taken: [Element, HighlightRange][], element: Element, range: HighlightRange): HighlightRange {
	const last = taken.at(-1);
	if (last?.[0] === element && last[1].line === range.line && last[1].end === range.start) {
		const merged: HighlightRange = { ...last[1], end: range.end };
		last[1] = merged;
		return merged;
	}
	taken.push([element, range]);
	return range;
}

/**
 * Searches the text of the elements in the content of the document's scroll view, in its content rows and columns:
 * the text of TextBlocks, the lines legacy components show, and the alt text of images that do not show. Borders and
 * canvases are not text, and no match crosses them.
 */
export class ElementSearchIndex implements SearchIndex {
	private readonly document: TuiDocument;
	private readonly contentLayouts: () => number;
	private readonly readings = new WeakMap<Element, Reading>();
	private scroller: ScrollView | undefined;
	private readAt = -1;
	private virtualVersion = -1;
	private placed: readonly (Reading | number)[] = [];
	private scrollTops: ReadonlyMap<ScrollView, number> = new Map();
	private virtualItemOffsets: number[] = [];
	private virtualMountedAtRead = new Map<number, Element>();
	private corpus: ElementCorpus | undefined;
	private normalizedQuery: string | undefined;
	private matches: AltScreenSearchMatch[] = [];
	/** The text each match takes, by the element it is in. */
	private matchRanges: [Element, HighlightRange][][] = [];
	private virtualSlicesByItem = new Map<number, VirtualMatchSlice[]>();
	private boundVirtualElements = new Map<number, Element>();
	private boundVirtualLeaves = new Map<number, Set<Element>>();
	private highlighted: readonly AltScreenSearchMatch[] | undefined;
	private highlightedRanges = new Map<Element, HighlightRange[]>();
	private current = -1;

	/**
	 * `contentLayouts` counts the layouts that may have changed the content, rather than only scrolled it. The index
	 * reads the elements again after one of them, or after a scroll view in the content scrolled, as that shows other
	 * text in the rows it takes; scrolling the document's scroll view leaves the content as it was.
	 */
	constructor(document: TuiDocument, contentLayouts: () => number) {
		this.document = document;
		this.contentLayouts = contentLayouts;
	}

	search(_scrollBox: LayoutBox | undefined, query: string): AltScreenSearchResult | undefined {
		const scroller = this.document.scrollingElement;
		if (!scroller) return undefined;
		let corpusChanged = false;
		const layouts = this.contentLayouts();
		const virtual = virtualSearchOf(scroller);
		const vVersion = virtual?.version ?? -1;
		if (
			!this.corpus ||
			scroller !== this.scroller ||
			layouts !== this.readAt ||
			vVersion !== this.virtualVersion ||
			scrolledSince(this.scrollTops)
		) {
			const { placed, scrollTops } = virtual ? this.readVirtual(scroller, virtual) : this.read(scroller);
			this.scroller = scroller;
			this.readAt = layouts;
			this.virtualVersion = virtual?.version ?? -1;
			this.scrollTops = scrollTops;
			if (!this.corpus || !samePlaced(placed, this.placed)) {
				this.corpus = buildCorpus(placed);
				corpusChanged = true;
			}
			this.placed = placed;
		}
		const normalizedQuery = normalizeQuery(query);
		const changed = corpusChanged || normalizedQuery !== this.normalizedQuery;
		if (changed) {
			this.normalizedQuery = normalizedQuery;
			const { spans, sources } = this.corpus;
			const ranges: [Element, HighlightRange][][] = [];
			this.virtualSlicesByItem = new Map();
			this.boundVirtualElements = new Map();
			this.boundVirtualLeaves = new Map();

			this.matches = findSearchCorpusMatches(this.corpus, normalizedQuery, (match, span, start, end) => {
				const source = sources[span]!;
				const corpusSpan = spans[span]!;
				const vItem = virtual ? (source.reading.virtualItem ?? source.reading.mountedVirtualItem) : undefined;
				if (vItem !== undefined) {
					const startCol = corpusSpan.linearColumns
						? corpusSpan.startCol + start - corpusSpan.textStart
						: corpusSpan.startCol;
					const endCol = corpusSpan.linearColumns
						? corpusSpan.startCol + end - corpusSpan.textStart
						: corpusSpan.endCol;
					const localRow = corpusSpan.row - (this.virtualItemOffsets[vItem] ?? 0);
					let list = this.virtualSlicesByItem.get(vItem);
					if (!list) this.virtualSlicesByItem.set(vItem, (list = []));
					list.push({ match, localRow, startCol, endCol });
				}
				if (source.reading.virtualItem !== undefined) {
					ranges[match] ??= [];
					return;
				}
				const range = rangeOf(source, corpusSpan, start, end);
				const element = source.reading.element;
				const taken = (ranges[match] ??= []);
				appendMatchRange(taken, element, range);
				if (vItem !== undefined) {
					const mountedRoot = this.virtualMountedAtRead.get(vItem);
					if (mountedRoot) this.boundVirtualElements.set(vItem, mountedRoot);
					let leaves = this.boundVirtualLeaves.get(vItem);
					if (!leaves) this.boundVirtualLeaves.set(vItem, (leaves = new Set()));
					leaves.add(element);
				}
			});
			this.matchRanges = ranges;
			this.highlighted = undefined;
		}
		return { matches: this.matches, changed };
	}

	/**
	 * The text of the elements to highlight for these matches, when they are the last this index found: the current
	 * match in bold and inverse, the others underlined. Undefined for no current match.
	 */
	highlights(matches: readonly AltScreenSearchMatch[], current: number): ReadonlyMap<Element, HighlightRange[]> | undefined {
		if (matches !== this.matches || current < 0) return undefined;
		if (this.highlighted !== matches) {
			this.highlighted = matches;
			this.highlightedRanges = new Map();
			this.current = -1;
			for (const taken of this.matchRanges) {
				if (!taken) continue;
				for (const [element, range] of taken) {
					range.attrs = CellAttr.Underline;
					let ranges = this.highlightedRanges.get(element);
					if (!ranges) this.highlightedRanges.set(element, (ranges = []));
					ranges.push(range);
				}
			}
		}
		const virtual = this.scroller ? virtualSearchOf(this.scroller) : undefined;
		if (virtual && this.scroller) {
			this.bindMountedVirtualHighlights(this.scroller, virtual, current);
		}
		if (current !== this.current) {
			for (const [, range] of this.matchRanges[this.current] ?? []) range.attrs = CellAttr.Underline;
			for (const [, range] of this.matchRanges[current] ?? []) range.attrs = CellAttr.Bold | CellAttr.Inverse;
			this.current = current;
		}
		return this.highlightedRanges;
	}

	private read(scroller: ScrollView): Walk {
		this.virtualItemOffsets = [];
		this.virtualMountedAtRead.clear();
		const walk = new Walk(this.readings);
		const { rect } = scroller[layoutSymbol];
		if (rect === EMPTY_RECT) return walk;
		// Rows and columns of the content: the scroll view's own offset cancels its scrollLeft and scrollTop.
		const content = { x: scroller.scrollLeft, y: scroller.scrollTop, width: rect.width, height: ALL_ROWS };
		const clip = { x: 0, y: 0, width: rect.width, height: ALL_ROWS };
		forEachVisibleChild(scroller, content, clip, clip, collect, walk);
		return walk;
	}

	private readVirtual(
		scroller: ScrollView,
		virtual: VirtualSearchAccess,
	): { readonly placed: readonly (Reading | number)[]; readonly scrollTops: ReadonlyMap<ScrollView, number> } {
		const placed: (Reading | number)[] = [];
		const scrollTops = new Map<ScrollView, number>();
		const offsets: number[] = [];
		const mountedAtRead = new Map<number, Element>();
		this.virtualItemOffsets = offsets;
		this.virtualMountedAtRead = mountedAtRead;
		if (scroller[layoutSymbol].rect === EMPTY_RECT) return { placed, scrollTops };

		virtual.readAll<VirtualSearchCachedPayload>({
			onMounted: (index, offset, left, innerWidth, child) => {
				offsets[index] = offset;
				const childNode = child[layoutSymbol];
				if (!childNode.inFlow || childNode.rect === EMPTY_RECT) return { rows: [] };
				mountedAtRead.set(index, child);
				const childRect: Rect = {
					x: left + childNode.shiftX,
					y: offset + childNode.shiftY,
					width: childNode.rect.width,
					height: childNode.rect.height,
				};
				const visible: Rect = { x: left, y: 0, width: innerWidth, height: ALL_ROWS };
				const childClip = intersect(visible, childRect);
				const itemWalk = new Walk(this.readings);
				collect(child, childRect, childClip, visible, itemWalk);
				for (const [view, top] of itemWalk.scrollTops) scrollTops.set(view, top);
				for (let i = 0; i < itemWalk.placed.length; i += 3) {
					const reading = itemWalk.placed[i] as Reading;
					reading.mountedVirtualItem = index;
					placed.push(reading, itemWalk.placed[i + 1] as number, itemWalk.placed[i + 2] as number);
				}
				return { rows: flattenItemRows(itemWalk.placed, left, offset) };
			},
			onCached: (index, offset, left, innerWidth, cached) => {
				offsets[index] = offset;
				if (cached.rows.length === 0) return cached;
				let reading = cached.reading;
				if (
					!reading ||
					reading.element !== scroller ||
					reading.virtualItem !== index ||
					reading.width !== innerWidth
				) {
					reading = {
						element: scroller,
						line: -1,
						source: null,
						version: 0,
						width: innerWidth,
						height: cached.rows.length,
						shown: EMPTY_RECT,
						rows: cached.rows,
						virtualItem: index,
					};
					cached.reading = reading;
				}
				placed.push(reading, left, offset);
				return cached;
			},
			onStandalone: (index, offset, left, innerWidth, element, itemRect) => {
				offsets[index] = offset;
				if (element.hidden || itemRect.height <= 0 || itemRect.width <= 0) {
					return { rows: [] };
				}
				const node = element[layoutSymbol];
				const shiftedRect: Rect = {
					x: node.shiftX,
					y: node.shiftY,
					width: itemRect.width,
					height: itemRect.height,
				};
				const visible: Rect = { x: 0, y: 0, width: innerWidth, height: ALL_ROWS };
				const clip = intersect(visible, shiftedRect);
				const tempWalk = new Walk(new WeakMap());
				collect(element, shiftedRect, clip, visible, tempWalk);
				const rows = flattenItemRows(tempWalk.placed, 0, 0);
				if (rows.length === 0) return { rows };
				const reading: Reading = {
					element: scroller,
					line: -1,
					source: null,
					version: 0,
					width: innerWidth,
					height: rows.length,
					shown: EMPTY_RECT,
					rows,
					virtualItem: index,
				};
				placed.push(reading, left, offset);
				return { rows, reading };
			},
		});

		return { placed, scrollTops };
	}

	private bindMountedVirtualHighlights(scroller: ScrollView, virtual: VirtualSearchAccess, current: number): void {
		const left = virtual.leftInset;
		const innerWidth = virtual.innerWidth;
		if (innerWidth <= 0) return;
		const activeCurrent = this.current >= 0 ? this.current : current;

		for (const child of scroller[layoutSymbol].children) {
			const childNode = child[layoutSymbol];
			if (!childNode.inFlow || childNode.rect === EMPTY_RECT) continue;
			const vItem = virtual.logicalIndexOf(child);
			if (vItem === undefined) continue;
			const slices = this.virtualSlicesByItem.get(vItem);
			if (!slices || slices.length === 0) continue;
			if (this.boundVirtualElements.get(vItem) === child) continue;

			const prevLeaves = this.boundVirtualLeaves.get(vItem);
			if (prevLeaves) {
				for (const leaf of prevLeaves) this.highlightedRanges.delete(leaf);
				const seenMatches = new Set<number>();
				for (const slice of slices) {
					if (seenMatches.has(slice.match)) continue;
					seenMatches.add(slice.match);
					const existing = this.matchRanges[slice.match];
					if (existing) {
						this.matchRanges[slice.match] = existing.filter(([el]) => !prevLeaves.has(el));
					}
				}
			}

			const localRect: Rect = {
				x: left + childNode.shiftX,
				y: childNode.shiftY,
				width: childNode.rect.width,
				height: childNode.rect.height,
			};
			const visible: Rect = { x: left, y: 0, width: innerWidth, height: ALL_ROWS };
			const localClip = intersect(visible, localRect);
			const itemWalk = new Walk(this.readings);
			collect(child, localRect, localClip, visible, itemWalk);

			const byRow: RowEntry[][] = [];
			for (let i = 0; i < itemWalk.placed.length; i += 3) {
				const reading = itemWalk.placed[i] as Reading;
				const x = itemWalk.placed[i + 1] as number;
				const y = itemWalk.placed[i + 2] as number;
				reading.rows.forEach((fragments, r) => {
					if (fragments && y + r >= 0) (byRow[y + r] ??= []).push({ x, fragments, reading, row: r });
				});
			}

			const newLeaves = new Set<Element>();
			for (const slice of slices) {
				const entries = byRow[slice.localRow];
				if (!entries) continue;
				const attrs = slice.match === activeCurrent ? CellAttr.Bold | CellAttr.Inverse : CellAttr.Underline;
				for (const { x, fragments, reading, row: elementRow } of entries) {
					for (const fragment of fragments) {
						if (fragment.kind !== TEXT) continue;
						const fragStart = x + fragment.col;
						const fragEnd = x + fragment.endCol;
						if (slice.endCol <= fragStart || slice.startCol >= fragEnd) continue;
						const overlapStart = Math.max(slice.startCol, fragStart);
						const overlapEnd = Math.min(slice.endCol, fragEnd);
						const from = fragment.linear ? overlapStart - fragStart : 0;
						const to = fragment.linear ? overlapEnd - fragStart : fragment.text.length;
						const range: HighlightRange =
							reading.line < 0
								? { line: -1, start: fragment.offset + from, end: fragment.offset + to, attrs }
								: {
										line: reading.line + elementRow,
										start: fragment.col + from,
										end: fragment.linear ? fragment.col + (overlapEnd - fragStart) : fragment.endCol,
										attrs,
									};
						const taken = (this.matchRanges[slice.match] ??= []);
						appendMatchRange(taken, reading.element, range);
						newLeaves.add(reading.element);
					}
				}
			}

			for (const leaf of newLeaves) {
				const leafRanges: HighlightRange[] = [];
				for (const taken of this.matchRanges) {
					if (!taken) continue;
					for (const [el, r] of taken) {
						if (el === leaf) leafRanges.push(r);
					}
				}
				leafRanges.sort((a, b) => a.line - b.line || a.start - b.start);
				this.highlightedRanges.set(leaf, leafRanges);
			}
			this.boundVirtualElements.set(vItem, child);
			this.boundVirtualLeaves.set(vItem, newLeaves);
		}
	}
}

function scrolledSince(scrollTops: ReadonlyMap<ScrollView, number>): boolean {
	for (const [view, scrollTop] of scrollTops) {
		if (view.scrollTop !== scrollTop) return true;
	}
	return false;
}

function samePlaced(a: readonly (Reading | number)[], b: readonly (Reading | number)[]): boolean {
	if (a.length !== b.length) return false;
	for (let index = 0; index < a.length; index++) {
		if (a[index] !== b[index]) return false;
	}
	return true;
}

/** The part of the search box a press is on. */
export type SearchBoxPart = "previous" | "next" | "input" | "box";

/**
 * The width of the search box on a screen `columns` wide, as TuiAltScreen sizes its search overlay: 40% of the screen,
 * rounded down, and at least 32 columns, within the screen less a column at each side.
 */
function searchBoxWidth(columns: number): number {
	return Math.max(1, Math.min(Math.max(Math.floor((columns * 40) / 100), 32), Math.max(1, columns - 2)));
}

/**
 * The box of an open search on TuiDomScreen, in the document's top layer, where TuiAltScreen shows its search
 * overlay: at the top right of the screen, a row below the top and a column left of the right edge, three rows high.
 * A border frames the native query Input and the result, and the navigation buttons stand on the bottom border.
 * Standard top-layer stacking applies: overlays shown after the search box render over it.
 */
export class SearchBoxElement extends Box {
	/** @internal */
	override readonly [hooksSymbol]: TopLayerHooks = {
		placeInTopLayer: (columns) => {
			const width = searchBoxWidth(columns);
			return { x: Math.max(1, columns - 1 - width), y: 1, width, height: 3 };
		},
		leaveTopLayer: () => {
			this.isShown = false;
			this.savedFocus = { kind: "none" };
			clearLayout(this);
		},
		savedFocus: () => this.savedFocus,
		retargetSavedFocus: (closingLayer, fallback) => {
			if (this.savedFocus.kind === "element" && nearestTopLayerOf(this.savedFocus.element) === closingLayer) {
				this.savedFocus = fallback;
			}
		},
	};
	readonly input = new Input();
	private readonly search: AltScreenSearchComponent;
	private readonly result = new TextBlock();
	private readonly navigation = new Box();
	private readonly previous = new TextBlock();
	private readonly separator = new TextBlock();
	private readonly next = new TextBlock();
	private isShown = false;
	private savedFocus: SavedFocus = { kind: "none" };

	constructor(
		search: AltScreenSearchComponent,
		onQueryInput: (query: string) => void,
		onPress: (event: TuiPointerEvent, part: SearchBoxPart) => void,
	) {
		super();
		this[layoutSymbol].topLayer = true;
		this.search = search;
		this.input.placeholder = "Find in transcript";
		this.input.autoFocus = true;
		this.input.style.paddingLeft = 1;
		this.input.value = search.getQuery();
		this.input.addEventListener("input", () => onQueryInput(this.input.value));
		this.result.style.dim = true;
		const frame = new Box();
		Object.assign(frame.style, { borderStyle: "solid", flexDirection: "row", flexGrow: 1 });
		frame.append(this.input, this.result);
		Object.assign(this.navigation.style, { position: "absolute", right: 2, bottom: 0, flexDirection: "row" });
		this.previous.style.cursor = "pointer";
		this.next.style.cursor = "pointer";
		this.navigation.append(new TextBlock(" "), this.previous, this.separator, this.next, new TextBlock(" "));
		this.append(frame, this.navigation);
		this.addEventListener("pointerdown", (event) => {
			const { target } = event;
			const part =
				target === this.previous ? "previous" : target === this.next ? "next" : target === this.input ? "input" : "box";
			onPress(event, part);
		});
	}

	/** Puts the box in the document, shows it on top of its top layer, and focuses its input. */
	show(document: TuiDocument): void {
		if (this.isShown) return;
		this.savedFocus = captureFocusSnapshot(document.root);
		document.root.append(this);
		this.isShown = true;
		topLayerOf(document.root).push(this);
		this.input.focus();
		invalidateLayout(this)?.requestRender();
	}

	/** Focuses the query input and raises the search box when it is not inert below a modal dialog. */
	focusInput(): void {
		if (!this.isShown || !canFocusElement(this.input)) return;
		const stack = topLayerOf(rootOf(this));
		if (stack.at(-1) !== this) {
			const index = stack.indexOf(this);
			if (index >= 0) {
				stack.splice(index, 1);
				stack.push(this);
			}
		}
		this.input.focus();
	}

	/** Syncs a programmatic query update into the native input. */
	setQuery(query: string): void {
		if (this.input.value !== query) this.input.value = query;
	}

	/** Takes the box out of the top layer and the document, restoring focus when focus was inside it. */
	hide(): void {
		if (!this.isShown) return;
		const root = rootOf(this);
		const active = root[layoutSymbol].extras?.activeElement ?? null;
		const hadFocus = active !== null && this.contains(active);
		const saved = this.savedFocus;
		this.savedFocus = { kind: "none" };
		retargetTopLayerFocus(root, this, saved);
		const stack = topLayerOf(root);
		const index = stack.indexOf(this);
		if (index >= 0) stack.splice(index, 1);
		hostOf(this)?.requestRender();
		this.isShown = false;
		clearLayout(this);
		this.remove();
		if (hadFocus) restoreFocusSnapshot(root, saved);
	}

	/**
	 * Shows the result and the navigation buttons of the search as the box is laid out on a screen `columns` wide, and
	 * gives the rest of the row to the query input. Returns whether any of it changed.
	 */
	update(columns: number): boolean {
		const { inputWidth, result, navigation } = this.search.layoutBox(searchBoxWidth(columns));
		let changed = false;
		if (this.input.style.width !== inputWidth) {
			this.input.style.width = inputWidth;
			changed = true;
		}
		changed = show(this.result, result ? ` ${result} ` : "") || changed;
		changed = show(this.previous, navigation?.previous ?? "") || changed;
		changed = show(this.separator, navigation?.separator ?? "") || changed;
		changed = show(this.next, navigation?.next ?? "") || changed;
		if (this.navigation.hidden !== !navigation) {
			this.navigation.hidden = !navigation;
			changed = true;
		}
		return changed;
	}
}

/** Shows `text` in the block, or hides the block for no text; returns whether that changed it. */
function show(block: TextBlock, text: string): boolean {
	let changed = false;
	if (block.hidden !== (text === "")) {
		block.hidden = text === "";
		changed = true;
	}
	if (text !== "" && block.textContent !== text) {
		block.textContent = text;
		changed = true;
	}
	return changed;
}
