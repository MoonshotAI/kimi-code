import type { StackSizing } from "../components/stack.ts";
import type { ParsedLine } from "./ansi-line.ts";
import { CellAttr, ColorMode, cellColor, packColor } from "./cell-buffer.ts";
import { withAlpha } from "./color.ts";
import {
	Box,
	type BoxHooks,
	CellCanvas,
	ensureExtras,
	type FlexItemStyle,
	hooksSymbol,
	hostOf,
	insetsOf,
	invalidateLayout,
	layoutSymbol,
	type PaintContext,
	type Rect,
	styleChangedSymbol,
} from "./element.ts";
import { intrinsicWidth, naturalHeight } from "./layout.ts";

const SASH_IDLE_FG = packColor(ColorMode.Palette16, 8);
const SASH_HOVER_FG = packColor(ColorMode.Palette16, 7);
const SASH_DRAG_BG = cellColor(withAlpha({ kind: "rgb", r: 128, g: 128, b: 128 }, 0.22));
const DOUBLE_CLICK_MS = 500;

interface SashDrag {
	readonly startCoord: number;
	readonly startMeasuredSize: number;
	readonly savedPaneSize: number | undefined;
	maxDelta: number;
	committed: boolean;
}

interface SplitAllocation {
	readonly leadSize: number;
	readonly sashSize: number;
	readonly trailSize: number;
	readonly sashHidden: boolean;
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function axisLimits(style: FlexItemStyle, vertical: boolean): { readonly min: number; readonly max: number } {
	const rawMin = vertical ? style.minHeight : style.minWidth;
	const rawMax = vertical ? style.maxHeight : style.maxWidth;
	const min = rawMin === undefined ? 0 : Math.max(0, Math.floor(rawMin));
	const max = rawMax === undefined ? Number.MAX_SAFE_INTEGER : Math.max(min, Math.floor(rawMax));
	return { min, max };
}

function computeSplitSizes(
	available: number,
	sizedPane: "leading" | "trailing",
	paneSize: number | undefined,
	leadingStyle: FlexItemStyle,
	trailingStyle: FlexItemStyle,
	vertical: boolean,
): { readonly leadSize: number; readonly trailSize: number; readonly clampedSized: number } {
	const lead = axisLimits(leadingStyle, vertical);
	const trail = axisLimits(trailingStyle, vertical);
	const sized = sizedPane === "leading" ? lead : trail;
	const flex = sizedPane === "leading" ? trail : lead;
	const desired = paneSize === undefined ? Math.floor(available / 2) : Math.round(paneSize);

	let sizedActual: number;
	let flexActual: number;
	const minSum = sized.min + flex.min;
	if (minSum > available) {
		sizedActual = minSum > 0 ? clamp(Math.round((available * sized.min) / minSum), 0, available) : 0;
		flexActual = available - sizedActual;
	} else {
		const low = Math.max(sized.min, available - flex.max);
		const high = Math.min(sized.max, available - flex.min);
		if (low <= high) {
			sizedActual = clamp(desired, low, high);
			flexActual = available - sizedActual;
		} else {
			sizedActual = clamp(desired, sized.min, Math.min(sized.max, available));
			flexActual = clamp(available - sizedActual, flex.min, flex.max);
		}
	}

	return sizedPane === "leading"
		? { leadSize: sizedActual, trailSize: flexActual, clampedSized: sizedActual }
		: { leadSize: flexActual, trailSize: sizedActual, clampedSized: sizedActual };
}

function fixedSizing(basis: number): StackSizing {
	return { basis, grow: 0, shrink: 0 };
}

function sashLine(glyph: string, count: number, fg: number, bg: number, attrs: number): ParsedLine {
	return {
		width: count,
		chars: new Array<string>(count).fill(glyph),
		fg: new Uint32Array(count).fill(fg),
		bg: new Uint32Array(count).fill(bg),
		attrs: new Uint8Array(count).fill(attrs),
		links: new Array<string>(count).fill(""),
		cursorColumn: null,
	};
}

class SplitSash extends CellCanvas {
	static override readonly reportsLayoutChanges = true;
	private readonly owner: SplitPane;
	hovered = false;
	dragging = false;

	constructor(owner: SplitPane) {
		super();
		this.owner = owner;
		this.style.userSelect = "none";
		this.style.cursor = "ew-resize";
	}

	syncCursor(vertical: boolean): void {
		const expected = vertical ? "ns-resize" : "ew-resize";
		if (this.style.cursor === "ew-resize" || this.style.cursor === "ns-resize") {
			this.style.cursor = expected;
		}
	}

	protected override measureWidth(): number {
		return this.owner.style.flexDirection === "column" ? 0 : 1;
	}

	protected override measureHeight(): number {
		return this.owner.style.flexDirection === "column" ? 1 : 0;
	}

	protected override paint(context: PaintContext): void {
		if (context.width <= 0 || context.height <= 0) return;
		const vertical = this.owner.style.flexDirection === "column";
		const borderColor = this.owner.style.borderColor;
		const customFg = borderColor === undefined ? undefined : cellColor(borderColor);
		const fg = this.dragging ? 0 : this.hovered ? (customFg ?? SASH_HOVER_FG) : (customFg ?? SASH_IDLE_FG);
		const bg = this.dragging ? SASH_DRAG_BG : 0;
		const attrs = this.dragging || this.hovered ? CellAttr.Bold : 0;

		if (vertical) {
			if (context.visible.y <= 0 && context.visible.y + context.visible.height > 0) {
				context.writeLine(sashLine("─", context.width, fg, bg, attrs), 0, 0);
			}
			return;
		}
		const cell = sashLine("│", 1, fg, bg, attrs);
		const end = context.visible.y + context.visible.height;
		for (let y = context.visible.y; y < end; y++) {
			context.writeLine(cell, 0, y);
		}
	}
}

/**
 * Two-pane container separated by a 1-cell draggable sash. Direction, visibility, border color, and min/max bounds
 * reuse standard Flex styles on SplitPane and its leading/trailing panes.
 */
export class SplitPane extends Box {
	readonly leading: Box;
	readonly trailing: Box;
	private readonly sash: SplitSash;
	private trackedPane: "leading" | "trailing" = "trailing";
	private trackedSize: number | undefined = undefined;
	private resetSize: number | undefined = undefined;
	private drag: SashDrag | undefined = undefined;
	private lastDragMaxDelta = 0;
	private lastCleanClick: { readonly time: number; readonly x: number; readonly y: number } | undefined = undefined;
	private lastAllocation: SplitAllocation | undefined = undefined;

	/** @internal */
	override readonly [hooksSymbol]: BoxHooks = {
		beforeLayout: (rect) => this.applyAllocation(rect.width, rect.height),
		naturalHeight: (width) => this.measureSplitHeight(width),
		intrinsicWidth: (width) => this.measureSplitWidth(width),
	};

	constructor() {
		super();
		this.leading = new Box();
		this.sash = new SplitSash(this);
		this.trailing = new Box();
		this.style.flexDirection = "row";
		super.append(this.leading, this.sash, this.trailing);
		this.bindSashEvents();
	}

	get sizedPane(): "leading" | "trailing" {
		return this.trackedPane;
	}

	set sizedPane(pane: "leading" | "trailing") {
		if (pane === this.trackedPane) return;
		this.trackedPane = pane;
		invalidateLayout(this)?.requestRender();
	}

	get paneSize(): number | undefined {
		return this.trackedSize;
	}

	set paneSize(size: number | undefined) {
		const normalized = size === undefined ? undefined : Math.max(0, Math.round(size));
		if (normalized === this.trackedSize) return;
		this.trackedSize = normalized;
		invalidateLayout(this)?.requestRender();
	}

	get defaultPaneSize(): number | undefined {
		return this.resetSize;
	}

	set defaultPaneSize(size: number | undefined) {
		this.resetSize = size === undefined ? undefined : Math.max(0, Math.round(size));
	}

	/** @internal */
	override [styleChangedSymbol](key: PropertyKey): void {
		if (key === "flexDirection") {
			if (this[layoutSymbol].style.flexDirection === undefined) {
				this[layoutSymbol].style.flexDirection = "row";
			}
			this.sash.syncCursor(this.isVertical());
		}
		super[styleChangedSymbol](key);
	}

	private isVertical(): boolean {
		return this[layoutSymbol].style.flexDirection === "column";
	}

	private bindSashEvents(): void {
		this.sash.addEventListener("pointerenter", () => {
			if (this.sash.hovered) return;
			this.sash.hovered = true;
			hostOf(this)?.requestRender();
		});
		this.sash.addEventListener("pointerleave", () => {
			if (!this.sash.hovered) return;
			this.sash.hovered = false;
			hostOf(this)?.requestRender();
		});
		this.sash.addEventListener("pointerdown", (event) => {
			if (event.button !== "left") return;
			event.preventDefault();
			const vertical = this.isVertical();
			const tracked = this.trackedPane === "leading" ? this.leading : this.trailing;
			const rect = tracked.getBoundingClientRect();
			const startMeasuredSize = vertical ? rect.height : rect.width;
			this.sash.setPointerCapture();
			if (!this.sash.hasPointerCapture()) return;
			this.drag = {
				startCoord: vertical ? event.y : event.x,
				startMeasuredSize,
				savedPaneSize: this.trackedSize,
				maxDelta: 0,
				committed: false,
			};
			this.sash.dragging = true;
			hostOf(this)?.requestRender();
		});
		this.sash.addEventListener("pointermove", (event) => {
			const drag = this.drag;
			if (!drag || !this.sash.hasPointerCapture()) return;
			const vertical = this.isVertical();
			const coord = vertical ? event.y : event.x;
			const delta = coord - drag.startCoord;
			drag.maxDelta = Math.max(drag.maxDelta, Math.abs(delta));
			if (delta === 0 && this.trackedSize === drag.savedPaneSize) return;
			const rawTarget =
				this.trackedPane === "leading" ? drag.startMeasuredSize + delta : drag.startMeasuredSize - delta;
			this.paneSize = this.clampTrackedForCurrentRect(rawTarget, vertical);
		});
		this.sash.addEventListener("pointerup", (event) => {
			if (this.drag && event.button === "left") {
				this.drag.committed = true;
			}
		});
		this.sash.addEventListener("lostpointercapture", () => {
			const drag = this.drag;
			this.drag = undefined;
			this.sash.dragging = false;
			this.lastDragMaxDelta = drag?.maxDelta ?? Number.POSITIVE_INFINITY;
			if (drag && !drag.committed) {
				this.lastCleanClick = undefined;
				this.paneSize = drag.savedPaneSize;
			}
			hostOf(this)?.requestRender();
		});
		this.sash.addEventListener("click", (event) => {
			if (event.button !== "left") return;
			if (this.lastDragMaxDelta > 1) {
				this.lastCleanClick = undefined;
				return;
			}
			const now = Date.now();
			const prev = this.lastCleanClick;
			const vertical = this.isVertical();
			const isDouble =
				prev !== undefined &&
				now - prev.time <= DOUBLE_CLICK_MS &&
				(vertical
					? prev.x === event.x && Math.abs(prev.y - event.y) <= 1
					: prev.y === event.y && Math.abs(prev.x - event.x) <= 1);
			if (isDouble) {
				this.lastCleanClick = undefined;
				this.paneSize = this.resetSize;
			} else {
				this.lastCleanClick = { time: now, x: event.x, y: event.y };
			}
		});
	}

	private clampTrackedForCurrentRect(desired: number, vertical: boolean): number {
		const rect = this[layoutSymbol].rect;
		const insets = insetsOf(this[layoutSymbol].style);
		const gap = this[layoutSymbol].style.gap ?? 0;
		const contentMain = Math.max(
			0,
			vertical ? rect.height - insets.top - insets.bottom : rect.width - insets.left - insets.right,
		);
		const available = Math.max(0, contentMain - (contentMain >= 1 ? 1 : 0) - 2 * gap);
		return computeSplitSizes(
			available,
			this.trackedPane,
			desired,
			this.leading.style,
			this.trailing.style,
			vertical,
		).clampedSized;
	}

	private allocateForContentMain(contentMain: number, vertical: boolean): SplitAllocation {
		const leadHidden = this.leading.hidden;
		const trailHidden = this.trailing.hidden;
		if (leadHidden && trailHidden) {
			return { leadSize: 0, sashSize: 0, trailSize: 0, sashHidden: true };
		}
		if (leadHidden) {
			return { leadSize: 0, sashSize: 0, trailSize: contentMain, sashHidden: true };
		}
		if (trailHidden) {
			return { leadSize: contentMain, sashSize: 0, trailSize: 0, sashHidden: true };
		}
		const gap = this[layoutSymbol].style.gap ?? 0;
		const sashSize = contentMain >= 1 ? 1 : 0;
		const available = Math.max(0, contentMain - sashSize - 2 * gap);
		const { leadSize, trailSize } = computeSplitSizes(
			available,
			this.trackedPane,
			this.trackedSize,
			this.leading.style,
			this.trailing.style,
			vertical,
		);
		return { leadSize, sashSize, trailSize, sashHidden: false };
	}

	private applyAllocation(width: number, height: number): void {
		const node = this[layoutSymbol];
		const vertical = this.isVertical();
		this.sash.syncCursor(vertical);
		const insets = insetsOf(node.style);
		const contentMain = Math.max(
			0,
			vertical ? height - insets.top - insets.bottom : width - insets.left - insets.right,
		);
		const next = this.allocateForContentMain(contentMain, vertical);
		this.writeChildSizing(next);
	}

	private writeChildSizing(next: SplitAllocation): void {
		const prev = this.lastAllocation;
		this.sash[layoutSymbol].hidden = next.sashHidden;
		ensureExtras(this.leading[layoutSymbol]).sizing = fixedSizing(next.leadSize);
		ensureExtras(this.sash[layoutSymbol]).sizing = fixedSizing(next.sashSize);
		ensureExtras(this.trailing[layoutSymbol]).sizing = fixedSizing(next.trailSize);
		if (
			!prev ||
			prev.leadSize !== next.leadSize ||
			prev.sashSize !== next.sashSize ||
			prev.trailSize !== next.trailSize ||
			prev.sashHidden !== next.sashHidden
		) {
			this.lastAllocation = next;
			const node = this[layoutSymbol];
			node.firstDirtyChild = 0;
			node.flowWidth = -1;
		}
	}

	private measureSplitHeight(width: number): number {
		const node = this[layoutSymbol];
		const insets = insetsOf(node.style);
		const innerW = Math.max(0, width - insets.left - insets.right);
		const vertical = this.isVertical();
		if (!vertical) {
			const alloc = this.allocateForContentMain(innerW, false);
			const leadH =
				!this.leading.hidden && alloc.leadSize > 0 ? naturalHeight(this.leading, Math.max(1, alloc.leadSize)) : 0;
			const trailH =
				!this.trailing.hidden && alloc.trailSize > 0 ? naturalHeight(this.trailing, Math.max(1, alloc.trailSize)) : 0;
			return insets.top + Math.max(leadH, trailH) + insets.bottom;
		}
		const leadHidden = this.leading.hidden;
		const trailHidden = this.trailing.hidden;
		if (leadHidden && trailHidden) return insets.top + insets.bottom;
		if (leadHidden) return insets.top + naturalHeight(this.trailing, Math.max(1, innerW)) + insets.bottom;
		if (trailHidden) return insets.top + naturalHeight(this.leading, Math.max(1, innerW)) + insets.bottom;
		const leadLimits = axisLimits(this.leading.style, true);
		const trailLimits = axisLimits(this.trailing.style, true);
		const leadAsk =
			this.trackedPane === "leading" && this.trackedSize !== undefined
				? this.trackedSize
				: naturalHeight(this.leading, Math.max(1, innerW));
		const trailAsk =
			this.trackedPane === "trailing" && this.trackedSize !== undefined
				? this.trackedSize
				: naturalHeight(this.trailing, Math.max(1, innerW));
		const gap = node.style.gap ?? 0;
		return (
			insets.top +
			clamp(leadAsk, leadLimits.min, leadLimits.max) +
			1 +
			2 * gap +
			clamp(trailAsk, trailLimits.min, trailLimits.max) +
			insets.bottom
		);
	}

	private measureSplitWidth(width: number): number {
		const node = this[layoutSymbol];
		const insets = insetsOf(node.style);
		const innerW = Math.max(1, width - insets.left - insets.right);
		const vertical = this.isVertical();
		const leadHidden = this.leading.hidden;
		const trailHidden = this.trailing.hidden;
		if (leadHidden && trailHidden) return insets.left + insets.right;
		if (vertical) {
			const leadW = leadHidden ? 0 : intrinsicWidth(this.leading, innerW);
			const trailW = trailHidden ? 0 : intrinsicWidth(this.trailing, innerW);
			return insets.left + Math.max(leadW, trailW) + insets.right;
		}
		if (leadHidden) return insets.left + intrinsicWidth(this.trailing, innerW) + insets.right;
		if (trailHidden) return insets.left + intrinsicWidth(this.leading, innerW) + insets.right;
		const leadLimits = axisLimits(this.leading.style, false);
		const trailLimits = axisLimits(this.trailing.style, false);
		const leadAsk =
			this.trackedPane === "leading" && this.trackedSize !== undefined
				? this.trackedSize
				: intrinsicWidth(this.leading, innerW);
		const trailAsk =
			this.trackedPane === "trailing" && this.trackedSize !== undefined
				? this.trackedSize
				: intrinsicWidth(this.trailing, innerW);
		const gap = node.style.gap ?? 0;
		return (
			insets.left +
			clamp(leadAsk, leadLimits.min, leadLimits.max) +
			1 +
			2 * gap +
			clamp(trailAsk, trailLimits.min, trailLimits.max) +
			insets.right
		);
	}
}
