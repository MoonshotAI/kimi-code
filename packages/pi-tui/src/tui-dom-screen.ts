import { AltScreenModes } from "./alt-screen-modes.ts";
import { ScrollView } from "./components/scroll-view.ts";
import type { ParsedLine } from "./dom/ansi-line.ts";
import { parseAnsiLine } from "./dom/ansi-line.ts";
import { CellBuffer, CellPools } from "./dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "./dom/document.ts";
import { FramePresenter } from "./dom/frame-presenter.ts";
import { type LegacyFrame, LegacyComponentBridge } from "./dom/legacy-bridge.ts";
import { LayoutEffects } from "./layout-effects.ts";
import { OSC133_ZONE_PREFIX } from "./layout.ts";
import { isImageLine } from "./terminal-image.ts";
import type { Terminal } from "./terminal.ts";
import {
	type Component,
	type LayoutEffect,
	TuiBase,
	type TuiStopOptions,
	VIEWPORT_TUI,
	type ViewportTUI,
} from "./tui.ts";
import type { TuiAltScreenOptions } from "./tui-alt-screen.ts";
import { sliceByColumn, visibleWidth } from "./utils.ts";
import { WheelScrollAccelerator, type WheelScrollLines } from "./wheel-scroll.ts";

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
 * projected onto elements of the document and drawn as the string-compositing renderer of TuiAltScreen draws it,
 * cell for cell. It is the last child of the document root, so elements added there are drawn above it.
 */
export class TuiDomScreen extends TuiBase implements ViewportTUI {
	readonly mode = "fullscreen" as const;
	readonly [VIEWPORT_TUI] = true as const;
	readonly document: TuiDocument;
	private readonly modes = new AltScreenModes(true);
	private readonly layoutEffects = new LayoutEffects();
	private readonly presenter = new FramePresenter();
	private readonly pools = new CellPools();
	private readonly bridge = new LegacyComponentBridge({ requestViewRender: () => this.requestViewRender() });
	private readonly implicitDocument: Component;
	private readonly implicitScrollView: ScrollView;
	private buffer: CellBuffer | undefined;
	private presentedWidth = 0;
	private presentedHeight = 0;
	private layoutRoot: Component | undefined;
	private currentFrame: LegacyFrame | undefined;
	private parsedRows = new Map<string, ParsedLine>();
	private previousParsedRows = new Map<string, ParsedLine>();
	private copyOnSelect: boolean;
	private readonly wheelScroll: WheelScrollAccelerator;

	constructor(terminal: Terminal, options: TuiDomScreenOptions = {}) {
		super(terminal);
		this.document = new TuiDocument({ requestRender: () => this.requestRender() });
		this.implicitDocument = {
			render: (width) => super.render(width),
			handleMouse: (event) => super.handleMouse(event),
			invalidate: () => {
				for (const child of this.children) child.invalidate();
			},
		};
		this.implicitScrollView = new ScrollView(this.implicitDocument, { follow: "end", primary: true });
		this.copyOnSelect = options.copyOnSelect ?? true;
		this.wheelScroll = new WheelScrollAccelerator(options.wheelScrollLines ?? 1);
	}

	get viewportTop(): number {
		return this.getPrimaryScrollView().scrollTop;
	}

	get isFollowingOutput(): boolean {
		return this.getPrimaryScrollView().isFollowingEnd;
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

	setWheelScrollLines(lines: WheelScrollLines): void {
		this.wheelScroll.setLines(lines);
	}

	setCopyOnSelect(enabled: boolean): void {
		this.copyOnSelect = enabled;
	}

	openSearch(_query?: string): void {}

	hasActiveSelection(): boolean {
		return false;
	}

	async copyActiveSelectionToClipboard(): Promise<boolean> {
		return false;
	}

	resetTextSelection(): void {}

	setLayoutRoot(component: Component | undefined): void {
		if (this.layoutRoot === component) return;
		this.layoutRoot = component;
		this.currentFrame = undefined;
		this.bridge.reset();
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

	override render(width: number): readonly string[] {
		return this.layoutRoot?.render(width) ?? super.render(width);
	}

	protected override getMountedRoots(): readonly Component[] {
		return this.layoutRoot ? [this.layoutRoot] : this.children;
	}

	protected override resetRenderState(): void {
		this.presentedWidth = 0;
		this.presentedHeight = 0;
	}

	/** The scroll view the viewport scrolls: the primary one of the last frame, else the implicit one. */
	private getPrimaryScrollView(): ScrollView {
		return this.currentFrame?.primaryScrollView ?? this.implicitScrollView;
	}

	/** The component tree to project, or undefined while the document holds nothing but the host's own elements. */
	private getProjectedRoot(): Component | undefined {
		if (this.layoutRoot) return this.layoutRoot;
		return this.children.length > 0 ? this.implicitScrollView : undefined;
	}

	protected override beforeTerminalStart(): void {
		this.resetRenderState();
		this.terminal.write(this.modes.enter());
	}

	protected override beforeTerminalStop(_options: TuiStopOptions): void {
		const restore = this.modes.restore("");
		if (restore !== undefined) this.terminal.write(restore);
	}

	protected override afterTerminalStop(options: TuiStopOptions): void {
		const output = this.modes.leave(options.preserveScreen === true, this.terminal.columns, (width) =>
			this.resolveFakeCursors(this.render(width)),
		);
		if (output !== undefined) this.terminal.write(output);
	}

	protected override getExitRestorePrefix(): string {
		return this.modes.exitRestorePrefix(super.getExitRestorePrefix());
	}

	protected override getExitRestoreSuffix(): string {
		return this.modes.exitRestoreSuffix(super.getExitRestoreSuffix());
	}

	protected override doRender(): void {
		if (this.stopped || !this.modes.active) return;
		const width = Math.max(1, this.terminal.columns);
		const height = Math.max(1, this.terminal.rows);
		let passReusableOutput = this.contentChanged ? undefined : this.currentFrame?.renderCache;
		this.contentChanged = false;
		const frame = this.layoutEffects.settle<LegacyFrame>({
			layout: () =>
				this.bridge.layout(this.document, this.getProjectedRoot(), width, height, passReusableOutput),
			beforeEffects: (pass) => {
				this.currentFrame = pass;
			},
			beforeNextPass: (pass, force, contentChanged) => {
				if (force) this.resetRenderState();
				passReusableOutput = contentChanged || this.contentChanged ? undefined : pass.renderCache;
				this.contentChanged = false;
			},
		});

		// Resolve fake cursors before compositing, which only tracks SGR codes
		let screen = this.resolveFakeCursors(
			this.bridge.paint(width, height).map((line) => line.replace(OSC133_ZONE_PREFIX, "")),
		);
		screen = this.compositeOverlays(screen, width, height);
		if (screen.length > height) screen = screen.slice(screen.length - height);
		const cursorPosition = this.extractCursorPosition(screen, height);
		const rows = this.applyLineResets(screen).map((line) => {
			if (isImageLine(line) || visibleWidth(line) <= width) return line;
			return sliceByColumn(line, 0, width, true);
		});

		const buffer = this.bufferFor(width, height);
		const cursor = paintDocument(this.document, buffer);
		this.writeRows(buffer, rows);
		const fullRedraw = width !== this.presentedWidth || height !== this.presentedHeight;
		if (fullRedraw) this.fullRedrawCount += 1;
		this.terminal.write(
			this.presenter.present(buffer, {
				fullRedraw,
				cursor: cursorPosition ?? cursor,
				showHardwareCursor: this.getShowHardwareCursor(),
			}),
		);
		this.presentedWidth = width;
		this.presentedHeight = height;
		this.currentFrame = frame;
	}

	private writeRows(buffer: CellBuffer, rows: readonly string[]): void {
		const parsed = new Map<string, ParsedLine>();
		for (let row = 0; row < rows.length; row++) {
			const line = rows[row]!;
			// Images are placed by a later commit; writing their escape sequences as cells would only garble them.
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
