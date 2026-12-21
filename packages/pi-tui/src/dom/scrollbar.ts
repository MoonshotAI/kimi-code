import type { ParsedLine } from "./ansi-line.ts";
import { CellAttr, type CellBuffer, ColorMode, cellColor, packColor } from "./cell-buffer.ts";
import { bordersOf, layoutSymbol, type Rect, type ScrollView, scrollMetricsSymbol } from "./element.ts";

/** Where a ScrollView draws its scroll bar on screen. */
export interface ScrollbarGeometry {
	readonly column: number;
	readonly trackTop: number;
	readonly trackHeight: number;
	readonly thumbTop: number;
	readonly thumbHeight: number;
	readonly maxScrollTop: number;
}

const TRACK_COLOR = packColor(ColorMode.Palette16, 8);
const THUMB_COLOR = packColor(ColorMode.Palette16, 7);

/**
 * The scroll bar of a view placed at `rect` on screen, or undefined while its content fits. The bar looks and sizes its
 * thumb as the scroll bars of legacy scroll views do: a grey │ track and a ┃ thumb, █ while dragged.
 */
export function scrollbarGeometry(view: ScrollView, rect: Rect): ScrollbarGeometry | undefined {
	const { contentHeight, viewportHeight } = view[scrollMetricsSymbol];
	const { style } = view[layoutSymbol];
	if (contentHeight <= viewportHeight || style.scrollbarWidth === "none") return undefined;
	const borders = bordersOf(style);
	const thin = style.scrollbarWidth === "thin";
	const trackHeight = rect.height - borders.top - borders.bottom;
	if (trackHeight <= 0) return undefined;
	const thumbHeight = Math.max(
		Math.min(2, trackHeight),
		Math.min(trackHeight, Math.round((trackHeight * viewportHeight) / contentHeight)),
	);
	const maxScrollTop = contentHeight - viewportHeight;
	const thumbOffset = Math.round((view.scrollTop / maxScrollTop) * (trackHeight - thumbHeight));
	const trackTop = rect.y + borders.top;
	return {
		column: rect.x + rect.width - 1 - (thin ? 0 : borders.right),
		trackTop,
		trackHeight,
		thumbTop: trackTop + thumbOffset,
		thumbHeight,
		maxScrollTop,
	};
}

/** The scrollTop that puts the thumb's grabbed row, `grabOffset` rows below its top, at row `pointerY`. */
export function scrollTopForThumb(geometry: ScrollbarGeometry, pointerY: number, grabOffset: number): number {
	const maxThumbOffset = geometry.trackHeight - geometry.thumbHeight;
	if (maxThumbOffset <= 0) return 0;
	const thumbOffset = Math.max(0, Math.min(maxThumbOffset, pointerY - geometry.trackTop - grabOffset));
	return Math.round((thumbOffset / maxThumbOffset) * geometry.maxScrollTop);
}

/**
 * Paints the bar of a view placed at `rect`. A thin bar draws only a bold ┃ thumb. A view that draws the right side of
 * its border gets the thumb on that side, in that side's color, and any other view over its last column, in
 * borderColor. While dragged, the thumb is in the default color.
 */
export function paintScrollbar(view: ScrollView, rect: Rect, clip: Rect, buffer: CellBuffer, dragged: boolean): void {
	const geometry = scrollbarGeometry(view, rect);
	if (!geometry || geometry.column < clip.x || geometry.column >= clip.x + clip.width) return;
	const { style } = view[layoutSymbol];
	const thin = style.scrollbarWidth === "thin";
	const thinColor = bordersOf(style).right > 0 ? (style.borderRightColor ?? style.borderColor) : style.borderColor;
	const end = Math.min(geometry.trackTop + geometry.trackHeight, clip.y + clip.height);
	for (let row = Math.max(geometry.trackTop, clip.y); row < end; row++) {
		const thumb = row >= geometry.thumbTop && row < geometry.thumbTop + geometry.thumbHeight;
		if (thin && !thumb) continue;
		const line = thin
			? cellLine("┃", dragged ? 0 : cellColor(thinColor))
			: cellLine(thumb ? (dragged ? "█" : "┃") : "│", thumb ? THUMB_COLOR : TRACK_COLOR);
		if (thin) line.attrs[0] = CellAttr.Bold;
		buffer.writeLine(line, geometry.column, row, clip.x, clip.x + clip.width);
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
		cursorColumn: null,
	};
}
