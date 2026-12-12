import type { ParsedLine } from "./dom/ansi-line.ts";
import { parseAnsiLine } from "./dom/ansi-line.ts";
import { CellBuffer, CellPools } from "./dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "./dom/document.ts";
import { FramePresenter } from "./dom/frame-presenter.ts";
import { LegacyComponentBridge } from "./dom/legacy-bridge.ts";
import type { LayoutFrame, LayoutRenderCache } from "./layout.ts";
import { isImageLine } from "./terminal-image.ts";
import type { Terminal } from "./terminal.ts";
import type { Component } from "./tui.ts";
import { AltScreenTuiBase, type TuiAltScreenOptions } from "./tui-alt-screen.ts";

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

/**
 * Alternate-screen TUI that lays out and paints a TuiDocument into terminal cells.
 *
 * The component tree the TUI itself holds - the layout root, or its children inside a scrolling viewport - is
 * projected onto elements of the document, which lay it out into the frame TuiAltScreen lays out for the same tree.
 * Everything else works as in TuiAltScreen, on that frame, and the rows it composites are drawn over the cells the
 * document's own elements paint.
 */
export class TuiDomScreen extends AltScreenTuiBase {
	readonly document: TuiDocument;
	private readonly presenter = new FramePresenter();
	private readonly pools = new CellPools();
	private readonly bridge = new LegacyComponentBridge({ requestViewRender: () => this.requestViewRender() });
	private buffer: CellBuffer | undefined;
	private presentedWidth = 0;
	private presentedHeight = 0;
	private parsedRows = new Map<string, ParsedLine>();
	private previousParsedRows = new Map<string, ParsedLine>();

	constructor(terminal: Terminal, options: TuiDomScreenOptions = {}) {
		super(terminal, undefined, undefined, options);
		this.document = new TuiDocument({ requestRender: () => this.requestRender() });
	}

	protected override resetRenderState(): void {
		super.resetRenderState();
		this.presentedWidth = 0;
		this.presentedHeight = 0;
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

	protected override writeFrame(
		screen: string[],
		width: number,
		height: number,
		cursor: { row: number; col: number } | null,
	): void {
		const fullRedraw = width !== this.presentedWidth || height !== this.presentedHeight;
		if (fullRedraw) this.fullRedrawCount += 1;
		const images = this.prepareImageFrame(screen, fullRedraw);
		const imageLines = new Map<number, string>();
		if (images.rewriteRows) {
			images.lines.forEach((line, row) => {
				if (isImageLine(line)) imageLines.set(row, line);
			});
		}
		const buffer = this.bufferFor(width, height);
		const documentCursor = paintDocument(this.document, buffer);
		this.writeRows(buffer, screen);
		this.terminal.write(
			this.presenter.present(buffer, {
				fullRedraw,
				rewriteRows: images.rewriteRows,
				before: images.before,
				rawLines: imageLines,
				rawLinesLast: images.drawImagesLast,
				cursor: cursor ?? documentCursor,
				showHardwareCursor: this.getShowHardwareCursor(),
			}),
		);
		this.presentedWidth = width;
		this.presentedHeight = height;
	}

	private writeRows(buffer: CellBuffer, rows: readonly string[]): void {
		const parsed = new Map<string, ParsedLine>();
		for (let row = 0; row < rows.length; row++) {
			const line = rows[row]!;
			if (line.length === 0 || isImageLine(line)) continue;
			let cells = parsed.get(line);
			if (!cells) {
				cells = this.parsedRows.get(line) ?? this.previousParsedRows.get(line) ?? parseAnsiLine(line, this.pools);
				parsed.set(line, cells);
			}
			buffer.writeLine(cells, 0, row, 0, buffer.width);
		}
		this.previousParsedRows = this.parsedRows;
		this.parsedRows = parsed;
	}

	private bufferFor(width: number, height: number): CellBuffer {
		if (this.buffer?.width !== width || this.buffer.height !== height) {
			this.buffer = new CellBuffer(width, height, this.pools);
		}
		return this.buffer;
	}
}
