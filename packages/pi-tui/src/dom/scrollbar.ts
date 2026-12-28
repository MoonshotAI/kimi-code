import type { ParsedLine } from "./ansi-line.ts";
import { type CellBuffer, ColorMode, packColor, TRANSPARENT } from "./cell-buffer.ts";
import {
	bordersOf,
	type Element,
	layoutSymbol,
	type Rect,
	type ScrollMetrics,
	ScrollView,
	scrollLeftSymbol,
	scrollMetricsSymbol,
	scrollTopSymbol,
} from "./element.ts";

/** Which scroll bar of a view: "x" goes across it and scrolls it sideways, "y" goes down its side. */
export type ScrollAxis = "x" | "y";

export interface ScrollableElement extends Element {
	readonly [scrollMetricsSymbol]: ScrollMetrics;
	scrollLeft: number;
	scrollTop: number;
}

export function isScrollableElement(element: Element): element is ScrollableElement {
	return scrollMetricsSymbol in element;
}

/** Where a ScrollView draws one of its scroll bars on screen. */
export interface ScrollbarGeometry {
	readonly axis: ScrollAxis;
	/** The row of a bar across the view, or the column of a bar down its side. */
	readonly line: number;
	/** Where the track starts: its left column across the view, or its top row down the side. */
	readonly trackStart: number;
	readonly trackLength: number;
	readonly thumbStart: number;
	readonly thumbLength: number;
	/** The scrollLeft, across the view, or the scrollTop, down the side, that puts the thumb at the end of the track. */
	readonly maxScroll: number;
}

const TRACK_COLOR = packColor(ColorMode.Palette16, 8);
const THUMB_COLOR = packColor(ColorMode.Palette16, 7);
const GLYPHS: Readonly<Record<ScrollAxis, { readonly track: string; readonly thumb: string }>> = {
	x: { track: "─", thumb: "━" },
	y: { track: "│", thumb: "┃" },
};

/**
 * The scroll bar along `axis` of a view placed at `rect` on screen, or undefined while its content fits that way, or
 * the view does not let the wheel scroll it that way, or has no column to spare for the bar. The bar down the side
 * looks and sizes its thumb as the scroll bars of legacy scroll views do: a grey │ track and a ┃ thumb, █ while
 * dragged. The bar across has ─ and ━ instead.
 */
export function scrollbarGeometry(view: ScrollableElement, rect: Rect, axis: ScrollAxis): ScrollbarGeometry | undefined {
	const metrics = view[scrollMetricsSymbol];
	const { style, extras, gutter } = view[layoutSymbol];
	const across = axis === "x";
	const content = across ? metrics.contentWidth : metrics.contentHeight;
	const viewport = across ? metrics.viewportWidth : metrics.viewportHeight;
	const overflow = across ? style.overflowX === "auto" : style.overflowY !== "hidden";
	if (content <= viewport || !overflow || extras?.hideScrollbar) return undefined;
	const isView = view instanceof ScrollView;
	if (!across && isView && !gutter) return undefined;
	const borders = bordersOf(style);
	const trackLength = viewport - (across ? borders.left + borders.right : borders.top + borders.bottom);
	if (trackLength <= 0) return undefined;
	const thumbLength = Math.max(
		Math.min(2, trackLength),
		Math.min(trackLength, Math.round((trackLength * viewport) / content)),
	);
	const maxScroll = content - viewport;
	const scroll = isView
		? view[across ? scrollLeftSymbol : scrollTopSymbol]
		: across
			? view.scrollLeft
			: view.scrollTop;
	const trackStart = across ? rect.x + borders.left : rect.y + borders.top;
	return {
		axis,
		line: across ? rect.y + rect.height - 1 - borders.bottom : rect.x + rect.width - 1 - borders.right,
		trackStart,
		trackLength,
		thumbStart: trackStart + Math.round((scroll / maxScroll) * (trackLength - thumbLength)),
		thumbLength,
		maxScroll,
	};
}

/**
 * The scrollLeft or scrollTop that puts the thumb's grabbed cell, `grabOffset` cells into the thumb, at `pointer`: the
 * pointer's column for a bar across the view, or its row for a bar down the side.
 */
export function scrollForThumb(geometry: ScrollbarGeometry, pointer: number, grabOffset: number): number {
	const maxThumbOffset = geometry.trackLength - geometry.thumbLength;
	if (maxThumbOffset <= 0) return 0;
	const thumbOffset = Math.max(0, Math.min(maxThumbOffset, pointer - geometry.trackStart - grabOffset));
	return Math.round((thumbOffset / maxThumbOffset) * geometry.maxScroll);
}

/**
 * Paints the bars of a view placed at `rect`, just inside its border: the one down its side, then the one across it.
 * The thumb of the `dragged` bar is █.
 */
export function paintScrollbars(
	view: ScrollableElement,
	rect: Rect,
	clip: Rect,
	buffer: CellBuffer,
	dragged: ScrollAxis | undefined,
): void {
	for (const axis of ["y", "x"] as const) {
		const geometry = scrollbarGeometry(view, rect, axis);
		if (geometry) paintScrollbar(view, geometry, clip, buffer, dragged === axis);
	}
}

function paintScrollbar(
	view: ScrollableElement,
	geometry: ScrollbarGeometry,
	clip: Rect,
	buffer: CellBuffer,
	dragged: boolean,
): void {
	const across = geometry.axis === "x";
	const [lineStart, lineEnd] = across ? [clip.y, clip.y + clip.height] : [clip.x, clip.x + clip.width];
	if (geometry.line < lineStart || geometry.line >= lineEnd) return;
	const glyphs = GLYPHS[geometry.axis];
	const start = Math.max(geometry.trackStart, across ? clip.x : clip.y);
	const end = Math.min(geometry.trackStart + geometry.trackLength, across ? clip.x + clip.width : clip.y + clip.height);
	for (let at = start; at < end; at++) {
		const thumb = at >= geometry.thumbStart && at < geometry.thumbStart + geometry.thumbLength;
		const glyph = thumb ? (dragged ? "█" : glyphs.thumb) : glyphs.track;
		const line = cellLine(glyph, thumb ? THUMB_COLOR : TRACK_COLOR, TRANSPARENT);
		buffer.writeLine(line, across ? at : geometry.line, across ? geometry.line : at, clip.x, clip.x + clip.width, view);
	}
}

export function cellLine(glyphs: string, fg: number, bg = 0): ParsedLine {
	const chars = [...glyphs];
	return {
		width: chars.length,
		chars,
		fg: new Uint32Array(chars.length).fill(fg),
		bg: new Uint32Array(chars.length).fill(bg),
		attrs: new Uint8Array(chars.length),
		links: new Array<string>(chars.length).fill(""),
		hrefs: new Array<string>(chars.length).fill(""),
		cursorColumn: null,
	};
}
