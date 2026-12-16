import { SEGMENT_RESET } from "../tui.ts";
import { sliceByColumn, visibleWidth } from "../utils.ts";
import { type ParsedLine, serializeCells, shownWidth } from "./ansi-line.ts";
import { AnsiComponentElement, renderedSymbol } from "./ansi-component-element.ts";
import { CellBuffer, cellColor } from "./cell-buffer.ts";
import {
	Box,
	type BoxStyle,
	createDocumentRoot,
	type Element,
	EMPTY_RECT,
	layoutSymbol,
	type PaintContext,
	type Rect,
	type ScrollView,
} from "./element.ts";
import { canvasHooksOf, contentFrame, intersect, screenRect, withStandaloneLayout } from "./layout.ts";
import { inDocumentFrame, TextSweep, textSweepSymbol, withTemporaryText } from "./text.ts";

export interface DocumentHost {
	requestRender(): void;
}

export interface CursorPosition {
	readonly row: number;
	readonly col: number;
}

interface Frame {
	readonly buffer: CellBuffer;
	cursor: CursorPosition | null;
}

interface ComponentLine {
	readonly line: string;
	readonly lineWidth: number;
	readonly boxStart: number;
	readonly boxEnd: number;
}

/** A column with this many children looks its first visible child up instead of walking to it. */
export const MANY_CHILDREN = 32;

export class TuiDocument {
	/**
	 * Created with the document and never replaced. Its box is always the viewport, so its own size and flex item
	 * styles have no effect, while padding, flexDirection and gap do.
	 */
	readonly root: Box;
	/** The ScrollView that scrolls the whole page. Set by the host. */
	scrollingElement: ScrollView | null = null;
	/** @internal */
	readonly [textSweepSymbol] = new TextSweep();

	constructor(host: DocumentHost) {
		this.root = createDocumentRoot(host);
	}
}

export function paintDocument(document: TuiDocument, buffer: CellBuffer): CursorPosition | null {
	const frame: Frame = { buffer, cursor: null };
	const { root } = document;
	const sweep = document[textSweepSymbol];
	const { rect } = root[layoutSymbol];
	inDocumentFrame(sweep, () => paintElement(root, rect, rect, frame));
	sweep.endFrame();
	return frame.cursor;
}

/**
 * Lays the element out as the only child of a column `width` columns wide (rounded down, and at least one) with no
 * height limit, paints it, and returns its rows as text with the escape codes that style it. A row ends at its last
 * cell that shows something. Lines of legacy components in it are passed on as the components rendered them, cut to
 * their boxes. The layout of the document the element is in stays as it was.
 */
export function renderElementToAnsiLines(element: Element, width: number): string[] {
	if (element.hidden) return [];
	const columns = Math.max(1, Math.floor(width));
	return withTemporaryText(() =>
		withStandaloneLayout(element, columns, (rect) => {
			const buffer = new CellBuffer(columns, rect.height);
			const clip = intersect(rect, { x: 0, y: 0, width: columns, height: rect.height });
			const componentLines: ComponentLine[][] = [];
			paintElement(element, rect, clip, { buffer, cursor: null });
			collectComponentLines(element, rect, clip, componentLines);
			return Array.from({ length: rect.height }, (_, y) => serializeRow(buffer, y, componentLines[y]));
		}),
	);
}

function collectComponentLines(element: Element, rect: Rect, clip: Rect, rows: ComponentLine[][]): void {
	if (element instanceof Box) {
		forEachVisibleChild(element, rect, clip, collectComponentLines, rows);
		return;
	}
	if (!(element instanceof AnsiComponentElement)) return;
	const { lines, lineOffset } = element[renderedSymbol];
	const boxStart = rect.x;
	const boxEnd = Math.min(rect.x + rect.width, clip.x + clip.width);
	for (let y = clip.y; y < clip.y + clip.height; y++) {
		let line = lines[lineOffset + y - rect.y];
		if (!line) continue;
		let lineWidth = visibleWidth(line);
		if (lineWidth > boxEnd - boxStart) {
			line = sliceByColumn(line, 0, boxEnd - boxStart, true);
			lineWidth = visibleWidth(line);
		}
		(rows[y] ??= []).push({ line, lineWidth, boxStart, boxEnd });
	}
}

function serializeRow(buffer: CellBuffer, y: number, componentLines: readonly ComponentLine[] = []): string {
	const shown = shownWidth(buffer, y);
	let row = "";
	let column = 0;
	for (const [index, { line, lineWidth, boxStart, boxEnd }] of componentLines.entries()) {
		row += serializeCells(buffer, y, column, boxStart) + line;
		column = boxEnd;
		const rowGoesOn = index < componentLines.length - 1 || shown > boxEnd;
		if (rowGoesOn) row += " ".repeat(boxEnd - boxStart - lineWidth) + SEGMENT_RESET;
	}
	return row + serializeCells(buffer, y, column, shown);
}

function paintElement(element: Element, rect: Rect, clip: Rect, frame: Frame): void {
	if (clip.width === 0 || clip.height === 0) return;
	if (element instanceof Box) {
		paintLeftBorder(element[layoutSymbol].style, rect, clip, frame.buffer);
		forEachVisibleChild(element, rect, clip, paintElement, frame);
	} else {
		canvasHooksOf(element)?.paint(paintContext(rect, clip, frame));
	}
}

function paintLeftBorder(style: BoxStyle, rect: Rect, clip: Rect, buffer: CellBuffer): void {
	if (style.borderLeftStyle !== "solid" || rect.x < clip.x) return;
	const border: ParsedLine = {
		width: 1,
		chars: ["│"],
		fg: Uint32Array.of(cellColor(style.borderLeftColor)),
		bg: new Uint32Array(1),
		attrs: new Uint8Array(1),
		links: [""],
		cursorColumn: null,
	};
	for (let y = clip.y; y < clip.y + clip.height; y++) buffer.writeLine(border, rect.x, y, clip.x, clip.x + clip.width);
}

export function forEachVisibleChild<T>(
	box: Box,
	rect: Rect,
	clip: Rect,
	visit: (child: Element, rect: Rect, clip: Rect, state: T, index: number) => void,
	state: T,
): void {
	const { children, style } = box[layoutSymbol];
	if (children.length === 0) return;
	const content = contentFrame(box, rect, clip);
	const visible = content.clip;
	if (visible.width === 0 || visible.height === 0) return;
	const column = style.flexDirection !== "row";
	const top = visible.y - content.y;
	const bottom = top + visible.height;
	let index = column && children.length >= MANY_CHILDREN ? firstVisibleChild(children, top) : 0;
	for (; index < children.length; index++) {
		const child = children[index]!;
		const childRect = child[layoutSymbol].rect;
		if (childRect === EMPTY_RECT) continue;
		if (column && childRect.y >= bottom) break;
		const childScreen = screenRect(content, childRect);
		const childClip = intersect(visible, childScreen);
		if (childClip.width > 0 && childClip.height > 0) visit(child, childScreen, childClip, state, index);
	}
}

/** The first child of a column that reaches past `top`, or an earlier one whose siblings are not all laid out. */
export function firstVisibleChild(children: readonly Element[], top: number): number {
	let low = 0;
	let high = children.length - 1;
	while (low < high) {
		const middle = (low + high) >>> 1;
		const bottom = bottomAt(children, middle, low);
		if (bottom === undefined) return low;
		if (bottom > top) high = middle;
		else low = middle + 1;
	}
	return low;
}

/** The bottom of the last child up to `index` that is laid out, looking back no further than `from`. */
function bottomAt(children: readonly Element[], index: number, from: number): number | undefined {
	for (let at = index; at >= from; at--) {
		const { rect } = children[at]![layoutSymbol];
		if (rect !== EMPTY_RECT) return rect.y + rect.height;
	}
	return undefined;
}

function paintContext(rect: Rect, clip: Rect, frame: Frame): PaintContext {
	const { buffer } = frame;
	return {
		width: rect.width,
		height: rect.height,
		visible: { x: clip.x - rect.x, y: clip.y - rect.y, width: clip.width, height: clip.height },
		writeLine(line, x, y) {
			const row = rect.y + y;
			if (row < clip.y || row >= clip.y + clip.height) return;
			buffer.writeLine(line, rect.x + x, row, clip.x, clip.x + clip.width);
		},
		setHardwareCursor(x, y) {
			const col = rect.x + x;
			const row = rect.y + y;
			if (col < clip.x || col >= clip.x + clip.width || row < clip.y || row >= clip.y + clip.height) return;
			const current = frame.cursor;
			if (current === null || row > current.row || (row === current.row && col < current.col)) {
				frame.cursor = { row, col };
			}
		},
	};
}
