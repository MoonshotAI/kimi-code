import type { ScrollView } from "./components/scroll-view.ts";
import type { LayoutFrame } from "./layout.ts";
import { getWordSegmenter } from "./utils.ts";

export const DOUBLE_CLICK_INTERVAL_MS = 500;
// Regular mode delegates double-click selection to the terminal emulator. Fullscreen owns mouse selection,
// so it uses iTerm2's default "characters considered part of a word" set:
// https://github.com/gnachman/iTerm2/blob/7f4ff739721f95d0b93003d8701c4523a7edf261/sources/Settings/iTermPreferences.m#L743
const TERMINAL_WORD_SELECTION_JOINERS = new Set(["/", "-", "+", "\\", "~", "_", "."]);
const wordSegmenter = getWordSegmenter();

export interface SelectionRange<P> {
	readonly start: P;
	readonly end: P;
}

export interface CellPoint {
	readonly row: number;
	readonly col: number;
	readonly boundary?: boolean;
}

export interface SelectionModel<P> {
	pressAt(x: number, y: number, overOverlay: boolean): P | undefined;
	pointAt(x: number, y: number, anchor: P): P | undefined;
	scrollViewOf(point: P): ScrollView | undefined;
	compare(a: P, b: P): number | undefined;
	wordAt(point: P): SelectionRange<P> | undefined;
	lineAt(point: P): SelectionRange<P>;
	textOf(range: SelectionRange<P>): string | undefined;
	linkAt(x: number, y: number): string | undefined;
	isAttached?(point: P): boolean;
	beforeEffects?(points: readonly P[], layout: LayoutFrame): void;
	afterEffects?(points: readonly P[], layout: LayoutFrame): ReadonlyMap<P, P>;
	/** Drops what beforeEffects kept, so a leaf that left the document is not held until the next frame. */
	clearEffects?(): void;
}

export function wordAround(
	text: string,
	position: number,
	measure: (segment: string) => number,
): { start: number; end: number } | undefined {
	const segments: Array<{ start: number; end: number; selectable: boolean; joiner: boolean }> = [];
	let start = 0;
	for (const segment of wordSegmenter.segment(text)) {
		const end = start + measure(segment.segment);
		const joiner = TERMINAL_WORD_SELECTION_JOINERS.has(segment.segment);
		segments.push({ start, end, selectable: segment.isWordLike === true || joiner, joiner });
		start = end;
	}
	const clicked = segments.findIndex((segment) => position >= segment.start && position < segment.end);
	if (clicked < 0) return undefined;
	const canJoin = (left: (typeof segments)[number], right: (typeof segments)[number]): boolean =>
		left.selectable && right.selectable && (left.joiner || right.joiner);
	let first = clicked;
	while (first > 0 && canJoin(segments[first - 1]!, segments[first]!)) first--;
	let last = clicked;
	while (last < segments.length - 1 && canJoin(segments[last]!, segments[last + 1]!)) last++;
	return { start: segments[first]!.start, end: segments[last]!.end };
}

export function selectionColumns(
	row: number,
	selection: { readonly start?: CellPoint; readonly end?: CellPoint },
	lineWidth: number,
	graphemeAt: (column: number) => { start: number; end: number } | undefined,
	firstColumn = 0,
	endColumn = lineWidth,
): { start: number; end: number } {
	let start = Math.max(0, firstColumn);
	let end = Math.min(lineWidth, endColumn);
	if (row === selection.start?.row) {
		start = graphemeAt(selection.start.col)?.start ?? Math.min(selection.start.col, lineWidth);
	}
	if (row === selection.end?.row) {
		end = selection.end.boundary
			? Math.min(selection.end.col, lineWidth)
			: (graphemeAt(selection.end.col)?.end ?? Math.min(selection.end.col + 1, lineWidth));
	}
	return { start: Math.max(firstColumn, start), end: Math.min(endColumn, end) };
}

export function topPaddingDelta(before: readonly string[], after: readonly string[]): number {
	const delta = after.length - before.length;
	if (delta === 0) return 0;
	const longer = delta > 0 ? after : before;
	const shorter = delta > 0 ? before : after;
	const padding = Math.abs(delta);
	for (let row = 0; row < padding; row++) if (longer[row] !== "") return 0;
	for (let row = 0; row < shorter.length; row++) if (shorter[row] !== longer[row + padding]) return 0;
	return delta;
}

export interface SelectionRelease {
	readonly click: boolean;
	readonly url: string | undefined;
	readonly clickCount: number;
	readonly startedSelection: boolean;
}

type Granularity = "character" | "word" | "line";

interface ClickTarget<P> {
	readonly timestamp: number;
	readonly count: number;
	readonly word: SelectionRange<P>;
}

export class TextSelection<P> {
	private readonly model: SelectionModel<P>;
	private anchor: P | undefined;
	private focus: P | undefined;
	private granularity: Granularity = "character";
	private initialRange: SelectionRange<P> | undefined;
	private lastClick: ClickTarget<P> | undefined;
	private heldAt: { readonly x: number; readonly y: number } | undefined;
	private dragged = false;
	private pressedUrl: string | undefined;
	private startedSelection = false;

	constructor(model: SelectionModel<P>) {
		this.model = model;
	}

	get pressing(): boolean {
		return this.heldAt !== undefined;
	}

	get dragging(): boolean {
		return this.heldAt !== undefined && this.startedSelection && this.dragged;
	}

	/** Whether the button is held on a press that has selected nothing yet: no word or line, and no drag. */
	protected get pressSelectedNothing(): boolean {
		return this.heldAt !== undefined && !this.dragged && this.anchor === this.focus;
	}

	get scrollView(): ScrollView | undefined {
		return this.startedSelection && this.anchor ? this.model.scrollViewOf(this.anchor) : undefined;
	}

	range(): SelectionRange<P> | undefined {
		const { anchor, focus } = this;
		if (!anchor || !focus) return undefined;
		const order = this.model.compare(anchor, focus);
		if (order === undefined || order === 0) return undefined;
		return order < 0 ? { start: anchor, end: focus } : { start: focus, end: anchor };
	}

	text(): string | undefined {
		const range = this.range();
		return range && this.model.textOf(range);
	}

	pressAt(x: number, y: number, overOverlay: boolean): void {
		this.heldAt = { x, y };
		const anchor = this.model.pressAt(x, y, overOverlay);
		const found = anchor && this.model.wordAt(anchor);
		const word = found && this.isBefore(found.start, found.end) ? found : undefined;
		const clickCount = this.countClick(word);
		const range = clickCount === 2 ? word : clickCount === 3 && anchor ? this.model.lineAt(anchor) : undefined;
		this.dragged = false;
		this.pressedUrl = range ? undefined : this.model.linkAt(x, y);
		this.startedSelection = anchor !== undefined;
		// A press anywhere ends the selection there is, as in a terminal, even where it cannot start one.
		if (!anchor) {
			this.clearRange();
			return;
		}
		this.granularity = range ? (clickCount === 2 ? "word" : "line") : "character";
		this.initialRange = range;
		this.anchor = range?.start ?? anchor;
		this.focus = range?.end ?? anchor;
	}

	dragTo(x: number, y: number): void {
		this.heldAt = { x, y };
		this.dragged = true;
		this.lastClick = undefined;
		this.pressedUrl = undefined;
		const point = this.startedSelection && this.anchor && this.model.pointAt(x, y, this.anchor);
		if (point) this.extendTo(point);
	}

	extendAfterScroll(x: number, y: number, scrollView: ScrollView): void {
		const point = this.anchor && this.model.pointAt(x, y, this.anchor);
		if (point && this.model.scrollViewOf(point) === scrollView) this.extendTo(point);
	}

	extendAcrossScroll(x: number, y: number, scroll: () => void): void {
		const underPointer = () => (this.heldAt && this.anchor ? this.model.pointAt(x, y, this.anchor) : undefined);
		const before = underPointer();
		scroll();
		const after = underPointer();
		if (after && (!before || this.model.compare(before, after) !== 0)) this.extendTo(after);
	}

	releaseAt(x: number, y: number): SelectionRelease | undefined {
		const heldAt = this.heldAt;
		if (!heldAt) return undefined;
		this.heldAt = undefined;
		const inPlace = heldAt.x === x && heldAt.y === y;
		let click = !this.dragged && inPlace;
		if (this.startedSelection && this.anchor) {
			const point = this.model.pointAt(x, y, this.anchor);
			if (point && this.releaseExtends(inPlace)) this.extendTo(point);
			click = !this.dragged && point !== undefined && this.model.compare(this.anchor, point) === 0;
		}
		const url = click ? this.pressedUrl : undefined;
		this.pressedUrl = undefined;
		return { click, url, clickCount: this.lastClick?.count ?? 1, startedSelection: this.startedSelection };
	}

	protected releaseExtends(_inPlace: boolean): boolean {
		return true;
	}

	releaseLost(): SelectionRelease | undefined {
		const heldAt = this.heldAt;
		const release = heldAt && this.releaseAt(heldAt.x, heldAt.y);
		return release && { ...release, click: false, url: undefined };
	}

	stopPressing(): void {
		this.heldAt = undefined;
	}

	clear(): void {
		this.heldAt = undefined;
		this.pressedUrl = undefined;
		this.dragged = false;
		this.clearRange();
	}

	forgetClicks(): void {
		this.lastClick = undefined;
	}

	dropDetached(): void {
		const { model, anchor, focus, lastClick } = this;
		if (!model.isAttached) return;
		if (anchor && focus && (!model.isAttached(anchor) || !model.isAttached(focus))) this.clearRange();
		if (lastClick && (!model.isAttached(lastClick.word.start) || !model.isAttached(lastClick.word.end))) {
			this.lastClick = undefined;
		}
	}

	beforeEffects(layout: LayoutFrame): void {
		this.model.beforeEffects?.(this.anchor ? this.points() : [], layout);
	}

	afterEffects(layout: LayoutFrame): void {
		if (!this.anchor) return;
		const moved = this.model.afterEffects?.(this.points(), layout);
		if (moved?.size) this.movePoints((point) => moved.get(point) ?? point);
	}

	/** Puts each point the selection keeps where `move` says it went. */
	protected movePoints(move: (point: P) => P): void {
		if (!this.anchor) return;
		const moveRange = ({ start, end }: SelectionRange<P>) => ({ start: move(start), end: move(end) });
		this.anchor = move(this.anchor);
		if (this.focus) this.focus = move(this.focus);
		if (this.initialRange) this.initialRange = moveRange(this.initialRange);
		if (this.lastClick) this.lastClick = { ...this.lastClick, word: moveRange(this.lastClick.word) };
	}

	clearEffects(): void {
		this.model.clearEffects?.();
	}

	private clearRange(): void {
		this.anchor = undefined;
		this.focus = undefined;
		this.granularity = "character";
		this.initialRange = undefined;
	}

	protected points(): P[] {
		return [
			this.anchor,
			this.focus,
			this.initialRange?.start,
			this.initialRange?.end,
			this.lastClick?.word.start,
			this.lastClick?.word.end,
		].filter((point) => point !== undefined);
	}

	private extendTo(point: P): void {
		const initial = this.initialRange;
		if (this.granularity === "character" || !initial) {
			this.focus = point;
			return;
		}
		const range = this.granularity === "word" ? this.model.wordAt(point) : this.model.lineAt(point);
		if (!range) return;
		if (this.isBefore(range.start, initial.start)) {
			this.anchor = initial.end;
			this.focus = range.start;
		} else {
			this.anchor = initial.start;
			this.focus = this.isBefore(range.end, initial.end) ? initial.end : range.end;
		}
	}

	private isBefore(a: P, b: P): boolean {
		const order = this.model.compare(a, b);
		return order !== undefined && order < 0;
	}

	private countClick(word: SelectionRange<P> | undefined): number {
		const now = Date.now();
		const previous = this.lastClick;
		const count =
			word &&
			previous &&
			now - previous.timestamp <= DOUBLE_CLICK_INTERVAL_MS &&
			this.model.compare(previous.word.start, word.start) === 0 &&
			this.model.compare(previous.word.end, word.end) === 0
				? (previous.count % 3) + 1
				: 1;
		this.lastClick = word ? { timestamp: now, count, word } : undefined;
		return count;
	}
}
