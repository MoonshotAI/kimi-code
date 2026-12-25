import type { ParsedLine } from "./ansi-line.ts";
import { CellAttr, type CellBuffer, ColorMode, cellColor, packColor } from "./cell-buffer.ts";
import { bordersOf, type Element, layoutSymbol, type Rect, type ScrollMetrics, scrollMetricsSymbol } from "./element.ts";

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
 * the view does not let the wheel scroll it that way. The bar down the side looks and sizes its thumb as the scroll
 * bars of legacy scroll views do: a grey │ track and a ┃ thumb, █ while dragged. The bar across has ─ and ━ instead.
 */
export function scrollbarGeometry(view: ScrollableElement, rect: Rect, axis: ScrollAxis): ScrollbarGeometry | undefined {
	const metrics = view[scrollMetricsSymbol];
	const { style } = view[layoutSymbol];
	const across = axis === "x";
	const content = across ? metrics.contentWidth : metrics.contentHeight;
	const viewport = across ? metrics.viewportWidth : metrics.viewportHeight;
	const overflow = across ? style.overflowX === "auto" : style.overflowY !== "hidden";
	if (content <= viewport || !overflow || style.scrollbarWidth === "none") return undefined;
	const borders = bordersOf(style);
	const thin = style.scrollbarWidth === "thin";
	// A thin bar runs along the whole side inside the border; any other along the content, beside the other bar.
	const trackLength = across
		? (thin ? rect.width : viewport) - borders.left - borders.right
		: (thin ? rect.height : viewport) - borders.top - borders.bottom;
	if (trackLength <= 0) return undefined;
	const thumbLength = Math.max(
		Math.min(2, trackLength),
		Math.min(trackLength, Math.round((trackLength * viewport) / content)),
	);
	const maxScroll = content - viewport;
	const scroll = across ? view.scrollLeft : view.scrollTop;
	const trackStart = across ? rect.x + borders.left : rect.y + borders.top;
	return {
		axis,
		// A thin bar is on the border, or over the content where there is none; any other just inside the border.
		line: across
			? rect.y + rect.height - 1 - (thin ? 0 : borders.bottom)
			: rect.x + rect.width - 1 - (thin ? 0 : borders.right),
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
 * Paints the bars of a view placed at `rect`: the one down its side, then the one across it. A thin bar draws only a
 * bold thumb, ┃ or ━. A view that draws the side of its border that a bar is on gets the thumb on that side, in that
 * side's color, and any other view over its last column or row, in borderColor. The thumb of the `dragged` bar is █,
 * or in the default color when thin.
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
	const { style } = view[layoutSymbol];
	const thin = style.scrollbarWidth === "thin";
	const borders = bordersOf(style);
	const onBorder = (across ? borders.bottom : borders.right) > 0;
	const sideColor = across ? style.borderBottomColor : style.borderRightColor;
	const thinColor = onBorder ? (sideColor ?? style.borderColor) : style.borderColor;
	const glyphs = GLYPHS[geometry.axis];
	const start = Math.max(geometry.trackStart, across ? clip.x : clip.y);
	const end = Math.min(geometry.trackStart + geometry.trackLength, across ? clip.x + clip.width : clip.y + clip.height);
	for (let at = start; at < end; at++) {
		const thumb = at >= geometry.thumbStart && at < geometry.thumbStart + geometry.thumbLength;
		if (thin && !thumb) continue;
		const line = thin
			? cellLine(glyphs.thumb, dragged ? 0 : cellColor(thinColor))
			: cellLine(thumb ? (dragged ? "█" : glyphs.thumb) : glyphs.track, thumb ? THUMB_COLOR : TRACK_COLOR);
		if (thin) line.attrs[0] = CellAttr.Bold;
		buffer.writeLine(line, across ? at : geometry.line, across ? geometry.line : at, clip.x, clip.x + clip.width);
	}
}

/** A line of one-cell glyphs in one foreground color on the terminal's background. */
export function cellLine(glyphs: string, fg: number): ParsedLine {
	const chars = [...glyphs];
	return {
		width: chars.length,
		chars,
		fg: new Uint32Array(chars.length).fill(fg),
		bg: new Uint32Array(chars.length),
		attrs: new Uint8Array(chars.length),
		links: new Array<string>(chars.length).fill(""),
		hrefs: new Array<string>(chars.length).fill(""),
		cursorColumn: null,
	};
}
