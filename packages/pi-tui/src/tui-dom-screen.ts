import { TextSelection } from "./alt-screen-selection.ts";
import { type ParsedLine, parseAnsiLine } from "./dom/ansi-line.ts";
import { CellAttr, CellBuffer, ColorMode, CONTINUATION, packColor, SPACE } from "./dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "./dom/document.ts";
import { FramePresenter } from "./dom/frame-presenter.ts";
import { LegacyComponentBridge } from "./dom/legacy-bridge.ts";
import {
	getScrollbarPaint,
	type LayoutBox,
	type LayoutFrame,
	type LayoutRenderCache,
	paintScrollbarCell,
	type ScrollbarPaint,
	scrollbarGlyph,
} from "./layout.ts";
import { isImageLine } from "./terminal-image.ts";
import type { Terminal } from "./terminal.ts";
import { type Component, CURSOR_MARKER, hideImagesUnderOverlay, SEGMENT_RESET, type ScreenPatch } from "./tui.ts";
import {
	AltScreenTuiBase,
	type ScreenFrame,
	type ScreenSelection,
	type SearchHighlightRange,
	selectionColumns,
	type TuiAltScreenOptions,
} from "./tui-alt-screen.ts";

export type TuiDomScreenOptions = Pick<
	TuiAltScreenOptions,
	| "openUrl"
	| "refocusMouseGuardMs"
	| "copyOnSelect"
	| "wheelScrollLines"
	| "onRightClickPaste"
	| "scrollToEndIndicator"
	| "copySelection"
>;

interface CellStyleChange {
	readonly setAttrs: number;
	readonly keepAttrs: number;
	readonly fg: number | undefined;
	readonly bg: number | undefined;
}

const SELECTED: CellStyleChange = { setAttrs: CellAttr.Inverse, keepAttrs: 0xff, fg: undefined, bg: undefined };
const PROBE_FG = packColor(ColorMode.Rgb, 0x010203);
const PROBE_BG = packColor(ColorMode.Rgb, 0x040506);
const PROBE_BACKGROUND = "\x1b[48;2;4;5;6m";
const PROBE_PEN = `\x1b[1;2;3;4;5;7;8;9;38;2;1;2;3m${PROBE_BACKGROUND}`;

function probeStyleChange(style: (text: string) => string): CellStyleChange {
	const plain = parseAnsiLine(style("x"));
	const probed = parseAnsiLine(PROBE_PEN + style("x"));
	const fg = probed.fg[0] ?? 0;
	const bg = probed.bg[0] ?? 0;
	return {
		setAttrs: plain.attrs[0] ?? 0,
		keepAttrs: probed.attrs[0] ?? 0,
		fg: fg === PROBE_FG ? undefined : fg,
		bg: bg === PROBE_BG ? undefined : bg,
	};
}

class ParsedLines {
	private readonly parse: (line: string) => ParsedLine;
	private current = new Map<string, ParsedLine>();
	private last = new Map<string, ParsedLine>();
	private beforeLast = new Map<string, ParsedLine>();

	constructor(parse: (line: string) => ParsedLine) {
		this.parse = parse;
	}

	get(line: string): ParsedLine {
		let parsed = this.current.get(line);
		if (!parsed) {
			parsed = this.last.get(line) ?? this.beforeLast.get(line) ?? this.parse(line);
			this.current.set(line, parsed);
		}
		return parsed;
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
 * Everything else works as in TuiAltScreen, on that frame. Each frame paints the rows of the components, then the
 * document's own elements over them, then the scroll bars, search highlights, jump-to-end label, overlays, selection
 * and flash messages over both.
 */
export class TuiDomScreen extends AltScreenTuiBase {
	readonly document: TuiDocument;
	private readonly presenter = new FramePresenter();
	private readonly bridge = new LegacyComponentBridge({ requestViewRender: () => this.requestViewRender() });
	private buffer: CellBuffer | undefined;
	private previousBuffer: CellBuffer | undefined;
	private presentedWidth = 0;
	private presentedHeight = 0;
	private readonly contentRows = new ParsedLines(parseAnsiLine);
	private readonly patchLines = new ParsedLines(parseWithPaddingCell);
	private readonly scrollbarGlyphs = new ParsedLines((glyph) => parseAnsiLine(PROBE_BACKGROUND + glyph));
	private searchStyles: { readonly match: CellStyleChange; readonly current: CellStyleChange } | undefined;
	private imageRows: readonly string[] = [];
	private lastFrame: { readonly frame: ScreenFrame; readonly scrollbars: readonly ScrollbarPaint[] } | undefined;
	private lastScreenLines: string[] | undefined;
	private readonly screenRows = this.createScreenRowModel(() => this.screenLines());
	protected override readonly textSelection = new TextSelection(this.screenRows);

	constructor(terminal: Terminal, options: TuiDomScreenOptions = {}) {
		super(terminal, undefined, undefined, options);
		this.document = new TuiDocument({ requestRender: () => this.requestRender() });
	}

	protected override resetRenderState(): void {
		super.resetRenderState();
		this.presentedWidth = 0;
		this.presentedHeight = 0;
		this.imageRows = [];
		this.lastFrame = undefined;
		this.lastScreenLines = undefined;
	}

	protected override layoutFrame(
		root: Component,
		width: number,
		height: number,
		reusableOutput: LayoutRenderCache | undefined,
	): LayoutFrame {
		const projected = this.getLayoutRoot() === undefined && this.children.length === 0 ? undefined : root;
		return this.bridge.layout(this.document, projected, width, height, reusableOutput);
	}

	protected override screenSelection(layout: LayoutFrame, height: number): ScreenSelection | undefined {
		const range = this.textSelection.range();
		return range && this.screenRows.onScreen(range, layout, height);
	}

	private screenLines(): readonly string[] {
		if (!this.lastScreenLines && this.lastFrame) {
			const { frame, scrollbars } = this.lastFrame;
			const content = frame.content.map((line, row) => withScrollbars(line, row, scrollbars, frame.width));
			this.lastScreenLines = this.finishScreen(this.composeScreen(frame, content), frame.width, frame.height).lines;
		}
		return this.lastScreenLines ?? [];
	}

	protected override drawFrame(frame: ScreenFrame): void {
		const { width, height, contentOffset } = frame;
		const fullRedraw = width !== this.presentedWidth || height !== this.presentedHeight;
		if (fullRedraw) this.fullRedrawCount += 1;
		const buffer = this.nextBuffer(width, height);
		const content = withoutImagesUnderOverlays(frame);
		const rowWidths = new Array<number>(height).fill(0);
		const imageRows = new Array<string>(height).fill("");
		const scrollbars = collectScrollbars(frame.layout.root, height, []);

		for (let row = 0; row < height; row++) {
			const line = content[row] ?? "";
			if (line.length === 0) continue;
			if (isImageLine(line)) {
				if (row >= contentOffset) imageRows[row - contentOffset] = line;
				continue;
			}
			const cells = this.contentRows.get(line);
			buffer.writeLine(cells, 0, row, 0, width);
			if (cells.chars[width] === CONTINUATION && !scrollbarCovers(scrollbars, row, width - 1)) {
				unstyleCutGrapheme(buffer, cells, row);
			}
			rowWidths[row] = cells.width;
		}
		const documentCursor = paintDocument(this.document, buffer);
		for (const paint of scrollbars) this.paintScrollbar(buffer, paint, frame.content, rowWidths);
		if (frame.overlays.some((overlay) => overlay.lines.some(isImageLine))) {
			const rows = frame.content.map((line, row) => withScrollbars(line, row, scrollbars, width));
			this.composeScreen(frame, rows).forEach((line, row) => {
				imageRows[row] = isImageLine(line) ? line : "";
			});
		}

		moveRowsUp(buffer, contentOffset);
		const screenWidths = rowWidths.map((_, row) => rowWidths[row + contentOffset] ?? 0);
		this.highlightSearchCells(buffer, frame.searchHighlights);
		if (frame.scrollToEndIndicator) this.drawPatch(buffer, frame.scrollToEndIndicator, imageRows, screenWidths);
		for (const overlay of frame.overlays) this.drawPatch(buffer, overlay, imageRows, screenWidths);
		this.highlightSelectedCells(buffer, frame.selection, imageRows, screenWidths);
		for (const flash of frame.flashes) this.drawPatch(buffer, flash, imageRows, screenWidths);

		const shiftedDocumentCursor =
			documentCursor && documentCursor.row >= contentOffset
				? { row: documentCursor.row - contentOffset, col: documentCursor.col }
				: null;
		const cursor = this.findCursor(frame, scrollbars) ?? shiftedDocumentCursor;
		const previousBuffer = this.previousBuffer;
		const previousImageRows = this.imageRows;
		const images = this.prepareImageFrame(imageRows, previousImageRows, fullRedraw, {
			any: true,
			has: (row) =>
				imageRows[row] !== previousImageRows[row] ||
				previousBuffer?.width !== width ||
				previousBuffer.height !== height ||
				!rowsEqual(previousBuffer, buffer, row),
		});
		const rawLines = new Map<number, string>();
		if (images.rewriteRows) {
			images.lines.forEach((line, row) => {
				if (isImageLine(line)) rawLines.set(row, line + SEGMENT_RESET);
			});
		}
		this.terminal.write(
			this.presenter.present(buffer, {
				fullRedraw,
				rewriteRows: images.rewriteRows,
				before: images.before,
				rawLines,
				rawLinesLast: images.drawImagesLast,
				cursor,
				showHardwareCursor: this.getShowHardwareCursor(),
			}),
		);
		this.presentedWidth = width;
		this.presentedHeight = height;
		this.imageRows = imageRows;
		this.lastFrame = { frame, scrollbars };
		this.lastScreenLines = undefined;
		this.contentRows.endFrame();
		this.patchLines.endFrame();
		this.scrollbarGlyphs.endFrame();
	}

	private nextBuffer(width: number, height: number): CellBuffer {
		const reusable = this.previousBuffer;
		const buffer = reusable?.width === width && reusable.height === height ? reusable : new CellBuffer(width, height);
		if (buffer === reusable) buffer.clear();
		this.previousBuffer = this.buffer;
		this.buffer = buffer;
		return buffer;
	}

	private paintScrollbar(
		buffer: CellBuffer,
		paint: ScrollbarPaint,
		content: readonly string[],
		rowWidths: number[],
	): void {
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
			buffer.chars[cell] = glyph.chars[0] ?? SPACE;
			buffer.fg[cell] = glyph.fg[0] ?? 0;
			buffer.bg[cell] = glyph.bg[0] === PROBE_BG ? bg : (glyph.bg[0] ?? bg);
			buffer.attrs[cell] = glyph.attrs[0] ?? 0;
			buffer.links[cell] = glyph.links[0] ?? "";
			rowWidths[row] = Math.max(Math.min(rowWidths[row]!, buffer.width), end);
		}
	}

	private highlightSearchCells(
		buffer: CellBuffer,
		highlights: ReadonlyMap<number, readonly SearchHighlightRange[]>,
	): void {
		if (highlights.size === 0) return;
		this.searchStyles ??= {
			match: probeStyleChange(this.searchMatchStyle),
			current: probeStyleChange(this.searchCurrentMatchStyle),
		};
		for (const [row, ranges] of highlights) {
			for (const range of ranges) {
				const style = range.current ? this.searchStyles.current : this.searchStyles.match;
				restyleCells(buffer, row, range.startCol, Math.min(range.endCol, buffer.width), style);
			}
		}
	}

	private highlightSelectedCells(
		buffer: CellBuffer,
		selection: ScreenSelection | undefined,
		imageRows: readonly string[],
		rowWidths: readonly number[],
	): void {
		if (!selection) return;
		const endRow = Math.min(selection.endRow, selection.end.row + 1, buffer.height);
		for (let row = Math.max(selection.firstRow, selection.start.row); row < endRow; row++) {
			if (imageRows[row]) continue;
			const lineWidth = rowWidths[row]!;
			const columns = selectionColumns(
				row,
				selection,
				lineWidth,
				(column) => (column >= 0 && column < lineWidth ? graphemeCells(buffer, row, column) : undefined),
				selection.firstColumn,
				selection.endColumn,
			);
			restyleCells(buffer, row, columns.start, Math.min(columns.end, buffer.width), SELECTED);
		}
	}

	private drawPatch(
		buffer: CellBuffer,
		patch: ScreenPatch,
		imageRows: readonly string[],
		rowWidths: number[],
	): void {
		patch.lines.forEach((line, index) => {
			const row = patch.row + index;
			if (row < 0 || row >= buffer.height || imageRows[row]) return;
			this.drawPatchLine(buffer, line, patch.col, row, patch.width);
			rowWidths[row] = buffer.width;
		});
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
		const patches = frame.scrollToEndIndicator ? [frame.scrollToEndIndicator] : [];
		for (const patch of [...patches, ...frame.overlays, ...frame.flashes]) {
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

function collectScrollbars(box: LayoutBox, height: number, paints: ScrollbarPaint[]): ScrollbarPaint[] {
	for (const child of box.children) collectScrollbars(child, height, paints);
	const paint = box.scrollView ? getScrollbarPaint(box, height) : undefined;
	if (paint && paint.firstRow < paint.endRow) paints.push(paint);
	return paints;
}

function scrollbarCovers(scrollbars: readonly ScrollbarPaint[], row: number, column: number): boolean {
	return scrollbars.some((paint) => paint.column === column && row >= paint.firstRow && row < paint.endRow);
}

function withScrollbars(line: string, row: number, scrollbars: readonly ScrollbarPaint[], width: number): string {
	let result = line;
	for (const paint of scrollbars) {
		if (row >= paint.firstRow && row < paint.endRow) result = paintScrollbarCell(paint, result, row, width);
	}
	return result;
}

function withoutImagesUnderOverlays(frame: ScreenFrame): readonly string[] {
	const { content, overlays, contentOffset } = frame;
	if (overlays.length === 0 || !content.some(isImageLine)) return content;
	const rows = [...content];
	for (const { row, col, width, lines } of overlays) {
		hideImagesUnderOverlay(rows, { row, col, width, height: lines.length }, contentOffset);
	}
	return rows;
}

function graphemeCells(buffer: CellBuffer, row: number, column: number): { start: number; end: number } {
	const base = row * buffer.width;
	let start = column;
	while (start > 0 && buffer.chars[base + start] === CONTINUATION) start--;
	let end = start + 1;
	while (end < buffer.width && buffer.chars[base + end] === CONTINUATION) end++;
	return { start, end };
}

function restyleCells(buffer: CellBuffer, row: number, start: number, end: number, change: CellStyleChange): void {
	const base = row * buffer.width;
	for (let index = base + Math.max(0, start); index < base + end; index++) {
		buffer.attrs[index] = (buffer.attrs[index]! & change.keepAttrs) | change.setAttrs;
		if (change.fg !== undefined) buffer.fg[index] = change.fg;
		if (change.bg !== undefined) buffer.bg[index] = change.bg;
	}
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
