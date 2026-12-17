import { TextSelection } from "./alt-screen-selection.ts";
import { applyEscapeCodes, type ParsedLine, type Pen, parseAnsiLine } from "./dom/ansi-line.ts";
import { CellBuffer, CONTINUATION, SPACE } from "./dom/cell-buffer.ts";
import { endDocumentFrame, paintTopLayer, paintTree, TuiDocument, topLayerRects } from "./dom/document.ts";
import type { Element, Rect } from "./dom/element.ts";
import { FramePresenter } from "./dom/frame-presenter.ts";
import { LegacyComponentBridge } from "./dom/legacy-bridge.ts";
import { DocumentPointer } from "./dom/pointer.ts";
import { type ElementPoint, ElementSelectionModel } from "./dom/selection.ts";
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
import { type Component, CURSOR_MARKER, hideImagesUnderOverlay, type ScreenPatch, type TuiMouseEvent } from "./tui.ts";
import {
	AltScreenTuiBase,
	type ScreenFrame,
	type SearchHighlightRange,
	type TuiAltScreenOptions,
} from "./tui-alt-screen.ts";
import { ansiCodeLength } from "./utils.ts";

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
 * Everything else works as in TuiAltScreen, on that frame, except text selection: it selects the text of the elements,
 * as a browser selects the text of a page. Each frame paints the rows of the components, then the document's own
 * elements over them, then the scroll bars, search highlights and selection, then the jump-to-end label and overlays,
 * then the document's top layer, and the flash messages over all of them. Pointer events over the top layer go to the
 * document; the others go to the components as in TuiAltScreen.
 */
export class TuiDomScreen extends AltScreenTuiBase {
	readonly document: TuiDocument;
	private readonly presenter = new FramePresenter();
	private readonly bridge = new LegacyComponentBridge({ requestViewRender: () => this.requestViewRender() });
	private buffer: CellBuffer | undefined;
	private previousBuffer: CellBuffer | undefined;
	private presentedWidth = 0;
	private presentedHeight = 0;
	private contentRows = new FrameCache(parseAnsiLine);
	private readonly patchLines = new FrameCache(parseWithPaddingCell);
	private readonly scrollbarGlyphs = new FrameCache(parseScrollbarGlyph);
	private searchStyles: { readonly match: StyleCodes; readonly current: StyleCodes } | undefined;
	private imageRows: readonly string[] = [];
	private contentOffset = 0;
	private readonly selectionModel: ElementSelectionModel;
	private readonly pointer: DocumentPointer;
	protected override readonly textSelection: TextSelection<ElementPoint>;

	constructor(terminal: Terminal, options: TuiDomScreenOptions = {}) {
		super(terminal, undefined, undefined, options);
		this.document = new TuiDocument({ requestRender: () => this.requestRender() });
		this.selectionModel = new ElementSelectionModel(this.document, () => this.buffer);
		this.textSelection = new TextSelection(this.selectionModel);
		this.pointer = new DocumentPointer(this.document);
	}

	/**
	 * The element that shows a component of the layout in the last frame, so that elements of the document, such as a
	 * Popover, can be placed against components that are not elements yet.
	 */
	elementOf(component: Component): Element | undefined {
		return this.bridge.elementOf(component);
	}

	protected override handleDocumentPointer(event: TuiMouseEvent, hostBusy: boolean): boolean {
		if (event.type === "click") return false;
		return this.pointer.handle(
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
	}

	protected override pointerLeftTerminal(): void {
		this.pointer.leave();
	}

	protected override resetRenderState(): void {
		super.resetRenderState();
		this.presentedWidth = 0;
		this.presentedHeight = 0;
		this.imageRows = [];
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

	protected override drawFrame(frame: ScreenFrame): void {
		const { width, height, contentOffset } = frame;
		const fullRedraw = width !== this.presentedWidth || height !== this.presentedHeight;
		if (fullRedraw) this.fullRedrawCount += 1;
		if (width !== this.presentedWidth) this.contentRows = new FrameCache((line) => parseAnsiLine(line, width));
		const buffer = this.nextBuffer(width, height);
		const popovers = topLayerRects(this.document, contentOffset).map(({ rect }) => rect);
		const content = withoutImagesUnder(frame, popovers);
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
		}
		const documentCursor = paintTree(this.document, buffer);
		for (const paint of scrollbars) this.paintScrollbar(buffer, paint, frame.content);
		if (frame.overlays.some((overlay) => overlay.lines.some(isImageLine))) {
			const rows = content.map((line, row) => withScrollbars(line, row, scrollbars, width));
			this.composeScreen(frame, rows).forEach((line, row) => {
				imageRows[row] = isImageLine(line) ? line : "";
			});
		}

		moveRowsUp(buffer, contentOffset);
		this.highlightSearchCells(buffer, frame.searchHighlights);
		const selected = this.textSelection.range();
		if (selected) this.selectionModel.highlight(selected, buffer, contentOffset);
		if (frame.scrollToEndIndicator) this.drawPatch(buffer, frame.scrollToEndIndicator, imageRows);
		for (const overlay of frame.overlays) this.drawPatch(buffer, overlay, imageRows);
		const topLayerCursor = paintTopLayer(this.document, buffer, contentOffset);
		endDocumentFrame(this.document);
		for (const flash of frame.flashes) this.drawPatch(buffer, flash, imageRows);

		const shiftedDocumentCursor =
			documentCursor && documentCursor.row >= contentOffset
				? { row: documentCursor.row - contentOffset, col: documentCursor.col }
				: null;
		const underneath = this.findCursor(frame, scrollbars) ?? shiftedDocumentCursor;
		const cursor = topLayerCursor ?? (underneath && !covers(popovers, underneath) ? underneath : null);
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
				if (isImageLine(line)) rawLines.set(row, line);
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
		this.contentOffset = contentOffset;
		this.contentRows.endFrame();
		this.patchLines.endFrame();
		this.scrollbarGlyphs.endFrame();
		this.pointer.afterFrame();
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

	private highlightSearchCells(
		buffer: CellBuffer,
		highlights: ReadonlyMap<number, readonly SearchHighlightRange[]>,
	): void {
		if (highlights.size === 0) return;
		this.searchStyles ??= {
			match: new StyleCodes(leadingCodes(this.searchMatchStyle("x"))),
			current: new StyleCodes(leadingCodes(this.searchCurrentMatchStyle("x"))),
		};
		for (const [row, ranges] of highlights) {
			for (const range of ranges) {
				const style = range.current ? this.searchStyles.current : this.searchStyles.match;
				const base = row * buffer.width;
				const end = base + Math.min(range.endCol, buffer.width);
				for (let index = base + Math.max(0, range.startCol); index < end; index++) style.restyle(buffer, index);
			}
		}
	}

	private drawPatch(buffer: CellBuffer, patch: ScreenPatch, imageRows: readonly string[]): void {
		patch.lines.forEach((line, index) => {
			const row = patch.row + index;
			if (row < 0 || row >= buffer.height || imageRows[row]) return;
			this.drawPatchLine(buffer, line, patch.col, row, patch.width);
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

/** The content rows without the images that the overlays or the boxes of the top layer, in screen rows, cover. */
function withoutImagesUnder(frame: ScreenFrame, popovers: readonly Rect[]): readonly string[] {
	const { content, overlays, contentOffset } = frame;
	if ((overlays.length === 0 && popovers.length === 0) || !content.some(isImageLine)) return content;
	const rows = [...content];
	for (const { row, col, width, lines } of overlays) {
		hideImagesUnderOverlay(rows, { row, col, width, height: lines.length }, contentOffset);
	}
	for (const { x, y, width, height } of popovers) {
		hideImagesUnderOverlay(rows, { row: y, col: x, width, height }, contentOffset);
	}
	return rows;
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
