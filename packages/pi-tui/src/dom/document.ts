import type { CellBuffer } from "./cell-buffer.ts";
import {
	type Box,
	CellCanvas,
	createDocumentRoot,
	type Element,
	hooksSymbol,
	layoutSymbol,
	type PaintContext,
	type Rect,
	type ScrollView,
} from "./element.ts";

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

export class TuiDocument {
	/**
	 * Created with the document and never replaced. Its box is always the viewport, so its own size and flex item
	 * styles have no effect, while padding, flexDirection and gap do.
	 */
	readonly root: Box;
	/** The ScrollView that scrolls the whole page. Set by the host. */
	scrollingElement: ScrollView | null = null;

	constructor(host: DocumentHost) {
		this.root = createDocumentRoot(host);
	}
}

export function paintDocument(document: TuiDocument, buffer: CellBuffer): CursorPosition | null {
	buffer.clear();
	const frame: Frame = { buffer, cursor: null };
	paintElement(document.root, frame);
	return frame.cursor;
}

function paintElement(element: Element, frame: Frame): void {
	const { rect, clip, children } = element[layoutSymbol];
	if (clip.width === 0 || clip.height === 0) return;
	if (element instanceof CellCanvas) element[hooksSymbol].paint(paintContext(rect, clip, frame));
	for (const child of children) paintElement(child, frame);
}

function paintContext(rect: Rect, clip: Rect, frame: Frame): PaintContext {
	const { buffer } = frame;
	return {
		width: rect.width,
		height: rect.height,
		visible: { x: clip.x - rect.x, y: clip.y - rect.y, width: clip.width, height: clip.height },
		pools: buffer.pools,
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
