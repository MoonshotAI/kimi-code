import { AltScreenModes } from "./alt-screen-modes.ts";
import { CellBuffer, CellPools } from "./dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "./dom/document.ts";
import { FramePresenter } from "./dom/frame-presenter.ts";
import { layoutDocument } from "./dom/layout.ts";
import { LayoutEffects } from "./layout-effects.ts";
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

/** Alternate-screen TUI that lays out and paints a TuiDocument into terminal cells. */
export class TuiDomScreen extends TuiBase implements ViewportTUI {
	readonly mode = "fullscreen" as const;
	readonly [VIEWPORT_TUI] = true as const;
	readonly document: TuiDocument;
	private readonly modes = new AltScreenModes(true);
	private readonly layoutEffects = new LayoutEffects();
	private readonly presenter = new FramePresenter();
	private readonly pools = new CellPools();
	private buffer: CellBuffer | undefined;
	private presentedWidth = 0;
	private presentedHeight = 0;
	private layoutRoot: Component | undefined;
	private copyOnSelect: boolean;
	private readonly wheelScroll: WheelScrollAccelerator;

	constructor(terminal: Terminal, options: TuiDomScreenOptions = {}) {
		super(terminal);
		this.document = new TuiDocument({ requestRender: () => this.requestRender() });
		this.copyOnSelect = options.copyOnSelect ?? true;
		this.wheelScroll = new WheelScrollAccelerator(options.wheelScrollLines ?? 1);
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
		this.layoutEffects.settle({
			layout: () => layoutDocument(this.document, width, height),
			beforeEffects: () => {},
			beforeNextPass: (_layout, force) => {
				if (force) this.resetRenderState();
			},
		});
		const buffer = this.bufferFor(width, height);
		const cursor = paintDocument(this.document, buffer);
		const fullRedraw = width !== this.presentedWidth || height !== this.presentedHeight;
		if (fullRedraw) this.fullRedrawCount += 1;
		this.terminal.write(
			this.presenter.present(buffer, { fullRedraw, cursor, showHardwareCursor: this.getShowHardwareCursor() }),
		);
		this.presentedWidth = width;
		this.presentedHeight = height;
	}

	private bufferFor(width: number, height: number): CellBuffer {
		if (this.buffer?.width !== width || this.buffer.height !== height) {
			this.buffer = new CellBuffer(width, height, this.pools);
		}
		return this.buffer;
	}
}
