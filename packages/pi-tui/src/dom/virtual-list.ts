import { AnsiComponentElement, linesAtSymbol } from "./ansi-component-element.ts";
import { documentOf, selectionEndpointsSymbol } from "./document.ts";
import {
	Box,
	bordersOf,
	detach,
	type Element,
	EMPTY_RECT,
	ensureChildArray,
	hooksSymbol,
	insetsOf,
	invalidateLayout,
	layoutSymbol,
	leaveTopLayerIfRemoved,
	markContainsPolled,
	type Rect,
	recountChildren,
	rootOf,
	type ScrollHooks,
	type ScrollLogicalPosition,
	ScrollView,
	scrollbarRows,
	scrollByRowsSymbol,
	scrollControlSymbol,
	scrollMetricsSymbol,
	scrollTarget,
	scrollToSymbol,
	styleChangedSymbol,
} from "./element.ts";
import { Image } from "./image.ts";
import {
	canvasHooksOf,
	clearLayout,
	columnChildWidth,
	flowHeight,
	needsLayout,
	placeElement,
	withStandaloneLayout,
} from "./layout.ts";
import { TextBlock, textChangesOf, withTemporaryText } from "./text.ts";

export type VirtualItemKey = string | number;

const DEFAULT_OVERSCAN_ROWS = 16;
const MAX_CONVERGENCE_ROUNDS = 4;
const MAX_CONTIGUOUS_SELECTION_SPAN = 64;
const NO_ITEMS: readonly never[] = Object.freeze([]);

export const virtualListSelectionSymbol = Symbol("pi-tui.dom.virtualListSelection");
export const virtualListSearchSymbol = Symbol("pi-tui.dom.virtualListSearch");

export interface VirtualSelectionAccess {
	logicalIndexOf(child: Element): number | undefined;
	visitGapItems(
		fromExclusive: number,
		toExclusive: number,
		visitItem: (element: Element, itemRect: Rect, gapBefore: number) => boolean,
	): number;
	readonly gap: number;
}

export interface VirtualCachedSearchEntry<Cached = unknown> {
	readonly width: number;
	readonly item: unknown;
	readonly stamp: readonly unknown[];
	readonly height: number;
	payload: Cached;
}

export interface VirtualSearchItemVisit<Cached = unknown> {
	onMounted(index: number, offset: number, left: number, innerWidth: number, child: Element): Cached;
	onCached(index: number, offset: number, left: number, innerWidth: number, cached: Cached): Cached;
	onStandalone(
		index: number,
		offset: number,
		left: number,
		innerWidth: number,
		element: Element,
		rect: Rect,
	): Cached;
}

export interface VirtualSearchAccess {
	readonly version: number;
	readonly itemCount: number;
	readonly innerWidth: number;
	readonly leftInset: number;
	logicalIndexOf(child: Element): number | undefined;
	readAll<Cached>(visit: VirtualSearchItemVisit<Cached>): void;
}

interface TopAnchor {
	readonly key: VirtualItemKey;
	readonly offsetInItem: number;
	readonly itemHeight: number;
	readonly index: number;
}

interface PendingScrollToIndex {
	readonly index: number;
	readonly block: ScrollLogicalPosition;
	readonly offset: number;
	readonly originTop: number;
}

interface PendingRelativeStep {
	readonly baseKey: VirtualItemKey;
	readonly baseIndex: number;
	readonly baseOffsetInItem: number;
	readonly deltaRows: number;
}

interface MountedEntry<T> {
	element: Element;
	index: number;
	item: T;
	renderedGen: number;
}

function defaultItemKey(_item: unknown, index: number): VirtualItemKey {
	return index;
}

function defaultEstimateHeight(): number {
	return 1;
}

function clampHeight(value: number): number {
	return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

/**
 * Virtualized vertical ScrollView for large variable-height item streams. Only the visible window, row-budgeted
 * overscan, and active selection anchors stay mounted in `children` (ordered by ascending item index), while item
 * offsets and hit indices resolve in O(log N).
 */
export class VirtualList<T = unknown> extends ScrollView {
	/** @internal */
	override readonly [hooksSymbol]: ScrollHooks = {
		contentWidth: (width) => this.contentWidth(width),
		afterLayout: () => {},
		naturalHeight: (width) => this.measureVirtualNaturalHeight(width),
		placeChildren: (width, height, left, top) => this.placeVirtualChildren(width, height, left, top),
	};
	/** @internal */
	readonly [virtualListSelectionSymbol]: VirtualSelectionAccess;
	/** @internal */
	readonly [virtualListSearchSymbol]: VirtualSearchAccess;

	private currentItems: readonly T[] = NO_ITEMS;
	private currentItemKey: (item: T, index: number) => VirtualItemKey = defaultItemKey;
	private currentRenderItem: ((item: T, index: number) => Element) | null = null;
	private currentEstimateHeight: (item: T, index: number, width: number) => number = defaultEstimateHeight;
	private currentOverscan = DEFAULT_OVERSCAN_ROWS;
	private currentGap = 0;

	private heights = new Int32Array(0);
	private measured = new Uint8Array(0);
	private bit = new Int32Array(1);
	private keys: VirtualItemKey[] = [];
	private keyToIndex = new Map<VirtualItemKey, number>();
	private prevItemByKey = new Map<VirtualItemKey, T>();
	private measuredHeightByKey = new Map<VirtualItemKey, number>();
	private searchCacheByKey = new Map<VirtualItemKey, VirtualCachedSearchEntry>();
	private mountedByKey = new Map<VirtualItemKey, MountedEntry<T>>();
	private elementToKey = new WeakMap<Element, VirtualItemKey>();
	private elementIndex = new WeakMap<Element, number>();

	private indexDirty = true;
	private indexedWidth = -1;
	private measuredWidth = -1;
	private lastLayoutWidth = -1;
	private renderGeneration = 0;
	private contentVersion = 0;

	private topAnchor: TopAnchor | undefined;
	private pendingScrollToIndex: PendingScrollToIndex | undefined;
	private pendingRelativeStep: PendingRelativeStep | undefined;
	private virtualPendingBottom = false;
	private explicitUnmeasuredTop: number | undefined;
	private followSuppressed = false;

	constructor() {
		super();
		const self = this;
		this[virtualListSelectionSymbol] = {
			logicalIndexOf: (child) => this.elementIndex.get(child),
			visitGapItems: (fromExclusive, toExclusive, visitItem) =>
				this.visitGapItems(fromExclusive, toExclusive, visitItem),
			get gap() {
				return self.currentGap;
			},
		};
		this[virtualListSearchSymbol] = {
			get version() {
				return self.contentVersion;
			},
			get itemCount() {
				return self.currentItems.length;
			},
			get innerWidth() {
				return self.effectiveIndexWidth();
			},
			get leftInset() {
				return insetsOf(self[layoutSymbol].style).left;
			},
			logicalIndexOf: (child) => this.elementIndex.get(child),
			readAll: (visit) => this.readAllForSearch(visit),
		};

		this[scrollControlSymbol].onExplicitScroll = (kind, targetTop, disableFollow) => {
			this.handleExplicitScroll(kind, targetTop, disableFollow);
		};
	}

	get items(): readonly T[] {
		return this.currentItems;
	}

	set items(items: readonly T[]) {
		if (items === this.currentItems) return;
		this.currentItems = items;
		this.renderGeneration++;
		this.contentVersion++;
		this.indexDirty = true;
		invalidateLayout(this)?.requestRender();
	}

	override get scrollTop(): number {
		return super.scrollTop;
	}

	override set scrollTop(scrollTop: number) {
		const previous = super.scrollTop;
		super.scrollTop = scrollTop;
		if (super.scrollTop === previous && this.indexDirty) {
			this.handleExplicitScroll("top", super.scrollTop, false);
		}
	}

	get itemKey(): (item: T, index: number) => VirtualItemKey {
		return this.currentItemKey;
	}

	set itemKey(itemKey: (item: T, index: number) => VirtualItemKey) {
		if (itemKey === this.currentItemKey) return;
		this.currentItemKey = itemKey;
		this.measuredHeightByKey.clear();
		this.prevItemByKey.clear();
		this.searchCacheByKey.clear();
		this.topAnchor = undefined;
		this.renderGeneration++;
		this.contentVersion++;
		this.indexDirty = true;
		invalidateLayout(this)?.requestRender();
	}

	get renderItem(): ((item: T, index: number) => Element) | null {
		return this.currentRenderItem;
	}

	set renderItem(renderItem: ((item: T, index: number) => Element) | null) {
		if (renderItem === this.currentRenderItem) return;
		this.currentRenderItem = renderItem;
		this.measuredHeightByKey.clear();
		this.searchCacheByKey.clear();
		this.renderGeneration++;
		this.contentVersion++;
		this.indexDirty = true;
		invalidateLayout(this)?.requestRender();
	}

	get estimateHeight(): (item: T, index: number, width: number) => number {
		return this.currentEstimateHeight;
	}

	set estimateHeight(estimateHeight: (item: T, index: number, width: number) => number) {
		if (estimateHeight === this.currentEstimateHeight) return;
		this.currentEstimateHeight = estimateHeight;
		this.indexDirty = true;
		invalidateLayout(this)?.requestRender();
	}

	get overscan(): number {
		return this.currentOverscan;
	}

	set overscan(overscan: number) {
		const normalized = Number.isFinite(overscan) ? Math.max(0, Math.trunc(overscan)) : 0;
		if (normalized === this.currentOverscan) return;
		this.currentOverscan = normalized;
		invalidateLayout(this)?.requestRender();
	}

	invalidateItem(key: VirtualItemKey): void {
		this.measuredHeightByKey.delete(key);
		this.searchCacheByKey.delete(key);
		const mounted = this.mountedByKey.get(key);
		if (mounted) mounted.renderedGen = -1;
		this.contentVersion++;
		this.indexDirty = true;
		invalidateLayout(this)?.requestRender();
	}

	invalidateAll(): void {
		this.measuredHeightByKey.clear();
		this.searchCacheByKey.clear();
		this.renderGeneration++;
		this.contentVersion++;
		this.indexDirty = true;
		invalidateLayout(this)?.requestRender();
	}

	indexAtOffset(offset: number): number {
		this.ensureIndex(this.effectiveIndexWidth());
		const n = this.currentItems.length;
		if (n === 0) return -1;
		if (Number.isNaN(offset) || offset < 0) return 0;
		const target = Math.trunc(offset);
		const gap = this.currentGap;
		const bit = this.bit;
		let pos = 0;
		let accHeight = 0;
		for (let mask = 1 << (31 - Math.clz32(n)); mask > 0; mask >>= 1) {
			const next = pos + mask;
			if (next >= n) continue;
			const nextHeight = accHeight + bit[next]!;
			if (nextHeight + next * gap <= target) {
				pos = next;
				accHeight = nextHeight;
			}
		}
		return pos;
	}

	getItemOffset(index: number): number {
		this.ensureIndex(this.effectiveIndexWidth());
		const n = this.currentItems.length;
		if (n === 0 || Number.isNaN(index)) return 0;
		const idx = Math.trunc(index);
		if (idx <= 0) return 0;
		if (idx >= n) return this.bitSum(n) + (n - 1) * this.currentGap;
		return this.bitSum(idx) + idx * this.currentGap;
	}

	getItemHeight(index: number): number {
		this.ensureIndex(this.effectiveIndexWidth());
		const n = this.currentItems.length;
		if (Number.isNaN(index)) return 0;
		const idx = Math.trunc(index);
		if (idx < 0 || idx >= n) return 0;
		return this.heights[idx]!;
	}

	scrollToIndex(
		index: number,
		options?: { readonly block?: ScrollLogicalPosition; readonly offset?: number },
	): void {
		if (Number.isNaN(index)) return;
		const block = options?.block ?? "start";
		const rawOffset = options?.offset ?? 0;
		const offset = Number.isFinite(rawOffset) ? Math.trunc(rawOffset) : 0;
		const targetIndex = Math.trunc(index);
		const originTop = this.scrollTop;
		this.pendingScrollToIndex = { index: targetIndex, block, offset, originTop };
		this.virtualPendingBottom = false;
		this.explicitUnmeasuredTop = undefined;
		this.pendingRelativeStep = undefined;
		this.followSuppressed = false;
		const ctrl = this[scrollControlSymbol];
		ctrl.consumePending();
		if (ctrl.hasLaidOut() && this.lastLayoutWidth > 0 && this.currentItems.length > 0) {
			this.ensureIndex(this.lastLayoutWidth);
			const n = this.currentItems.length;
			const clampedIdx = Math.max(0, Math.min(n - 1, targetIndex));
			const insets = insetsOf(this[layoutSymbol].style);
			const shownHeight = Math.max(0, this[scrollMetricsSymbol].viewportHeight - insets.top - insets.bottom);
			const totalItemsHeight = this.getItemOffset(n);
			const maxTop = Math.max(0, totalItemsHeight - shownHeight);
			const base = scrollTarget(
				block,
				originTop,
				this.getItemOffset(clampedIdx),
				this.heights[clampedIdx]!,
				shownHeight,
			);
			const estTop = Math.max(0, Math.min(maxTop, base + offset));
			ctrl.syncScrollTop(estTop, insets.top + totalItemsHeight + insets.bottom);
			if (ctrl.isStick()) ctrl.setFollowingBottom(estTop >= maxTop);
		}
		invalidateLayout(this)?.requestRender();
	}

	/** @internal */
	override [styleChangedSymbol](key: PropertyKey): void {
		if (key === "gap") {
			this.currentGap = Math.max(0, Math.trunc(this[layoutSymbol].style.gap ?? 0));
			this.contentVersion++;
		}
		super[styleChangedSymbol](key);
	}

	/** @internal */
	override [scrollByRowsSymbol](deltaY: number): number {
		const requested = Number.isFinite(deltaY) ? Math.trunc(deltaY) : 0;
		if (requested === 0 || this[layoutSymbol].style.overflowY === "hidden") return requested;
		const ctrl = this[scrollControlSymbol];
		if (!ctrl.hasLaidOut() || this.lastLayoutWidth <= 0 || this.currentItems.length === 0) {
			return super[scrollByRowsSymbol](requested);
		}
		this.ensureIndex(this.lastLayoutWidth);
		const maxTop = this.maxVirtualScrollTop();
		const start = ctrl.isStick() && ctrl.isFollowingBottom() ? maxTop : this.scrollTop;
		if ((requested < 0 && start <= 0) || (requested > 0 && start >= maxTop)) return requested;

		const naiveNext = Math.max(0, Math.min(maxTop, start + requested));
		const lowIdx = this.indexAtOffset(Math.min(start, naiveNext));
		const highIdx = this.indexAtOffset(Math.max(start, naiveNext));
		let allMeasured = true;
		for (let i = lowIdx; i <= highIdx; i++) {
			if (this.measured[i] === 0) {
				allMeasured = false;
				break;
			}
		}
		if (allMeasured) {
			this[scrollToSymbol](this.scrollLeft, naiveNext);
			this.captureTopAnchor(naiveNext);
			this.explicitUnmeasuredTop = undefined;
			return requested - (naiveNext - start);
		}

		if (requested < 0) {
			let boundary = this.indexAtOffset(start);
			while (boundary > lowIdx && this.measured[boundary - 1] === 1) boundary--;
			const boundaryTop = this.getItemOffset(boundary);
			const consumedMeasured = Math.max(0, start - boundaryTop);
			const remainingUp = requested + consumedMeasured;
			this[scrollToSymbol](this.scrollLeft, naiveNext);
			if (remainingUp < 0 && boundary > 0) {
				this.pendingRelativeStep = {
					baseKey: this.keys[boundary]!,
					baseIndex: boundary,
					baseOffsetInItem: 0,
					deltaRows: remainingUp,
				};
				this.explicitUnmeasuredTop = undefined;
				this.topAnchor = undefined;
			} else {
				this.captureTopAnchor(naiveNext);
				this.explicitUnmeasuredTop = undefined;
			}
			return 0;
		}

		let boundary = this.indexAtOffset(start);
		while (boundary < highIdx && this.measured[boundary + 1] === 1) boundary++;
		const boundaryBottom = this.getItemOffset(boundary) + this.heights[boundary]!;
		const consumedMeasured = Math.max(0, boundaryBottom - start);
		const remainingDown = requested - consumedMeasured;
		this[scrollToSymbol](this.scrollLeft, naiveNext);
		if (remainingDown > 0 && boundary + 1 < this.currentItems.length) {
			this.pendingRelativeStep = {
				baseKey: this.keys[boundary]!,
				baseIndex: boundary,
				baseOffsetInItem: this.heights[boundary]!,
				deltaRows: remainingDown,
			};
			this.explicitUnmeasuredTop = undefined;
			this.topAnchor = undefined;
		} else {
			this.captureTopAnchor(naiveNext);
			this.explicitUnmeasuredTop = undefined;
		}
		return 0;
	}

	private handleExplicitScroll(kind: "top" | "bottom" | "stick", targetTop: number, disableFollow: boolean): void {
		this.pendingScrollToIndex = undefined;
		this.pendingRelativeStep = undefined;
		if (kind === "bottom") {
			this.virtualPendingBottom = true;
			this.explicitUnmeasuredTop = undefined;
			this.followSuppressed = false;
			this.topAnchor = undefined;
			return;
		}
		if (kind === "stick") {
			this.followSuppressed = false;
			if (this[scrollControlSymbol].isStick()) {
				this.virtualPendingBottom = true;
				this.explicitUnmeasuredTop = undefined;
				this.topAnchor = undefined;
			}
			return;
		}
		this.virtualPendingBottom = false;
		this.followSuppressed = disableFollow;
		const ctrl = this[scrollControlSymbol];
		const wasFollowing = ctrl.isStick() && ctrl.isFollowingBottom();
		if (ctrl.isStick() && (disableFollow || this[layoutSymbol].dirty || !ctrl.hasLaidOut())) {
			ctrl.setFollowingBottom(false);
		}
		if (this.lastLayoutWidth > 0 && !this.indexDirty && this.currentItems.length > 0) {
			const clamped = Math.max(0, Math.min(this.maxVirtualScrollTop(), targetTop));
			const idx = this.indexAtOffset(clamped);
			const exactOffset =
				idx >= 0 &&
				this.measured[idx] === 1 &&
				(this.allMeasuredBetween(0, idx) ||
					(!wasFollowing &&
						this.topAnchor !== undefined &&
						this.allMeasuredBetween(this.topAnchor.index, idx)));
			if (exactOffset) {
				this.topAnchor = {
					key: this.keys[idx]!,
					offsetInItem: Math.max(0, clamped - this.getItemOffset(idx)),
					itemHeight: this.heights[idx]!,
					index: idx,
				};
				this.explicitUnmeasuredTop = undefined;
				return;
			}
		}
		this.topAnchor = undefined;
		this.explicitUnmeasuredTop = targetTop;
	}

	private allMeasuredBetween(a: number, b: number): boolean {
		const lo = Math.max(0, Math.min(a, b));
		const hi = Math.min(this.currentItems.length - 1, Math.max(a, b));
		for (let i = lo; i <= hi; i++) {
			if (this.measured[i] === 0) return false;
		}
		return true;
	}

	private effectiveIndexWidth(): number {
		if (this.lastLayoutWidth > 0) return this.lastLayoutWidth;
		const node = this[layoutSymbol];
		const insets = insetsOf(node.style);
		if (node.rect !== EMPTY_RECT) {
			return Math.max(0, this.contentWidth(node.rect.width) - insets.left - insets.right);
		}
		if (node.style.width !== undefined) {
			return Math.max(0, this.contentWidth(node.style.width) - insets.left - insets.right);
		}
		return this.indexedWidth >= 0 ? this.indexedWidth : 0;
	}

	private maxVirtualScrollTop(): number {
		const insets = insetsOf(this[layoutSymbol].style);
		const shownHeight = Math.max(0, this[scrollMetricsSymbol].viewportHeight - insets.top - insets.bottom);
		return Math.max(0, this.getItemOffset(this.currentItems.length) - shownHeight);
	}

	private measureVirtualNaturalHeight(width: number): number {
		const insets = insetsOf(this[layoutSymbol].style);
		const innerWidth = Math.max(0, this.contentWidth(width) - insets.left - insets.right);
		this.ensureIndex(innerWidth);
		return insets.top + this.getItemOffset(this.currentItems.length) + insets.bottom;
	}

	private ensureIndex(width: number): void {
		const styleGap = Math.max(0, Math.trunc(this[layoutSymbol].style.gap ?? 0));
		if (styleGap !== this.currentGap) this.currentGap = styleGap;
		if (!this.indexDirty && this.indexedWidth === width) return;

		const items = this.currentItems;
		const n = items.length;
		if (this.heights.length < n) {
			const cap = Math.max(n, this.heights.length * 2, 32);
			this.heights = new Int32Array(cap);
			this.measured = new Uint8Array(cap);
			this.bit = new Int32Array(cap + 1);
		} else if (this.bit.length < n + 1) {
			this.bit = new Int32Array(n + 1);
		}

		const nextKeyToIndex = new Map<VirtualItemKey, number>();
		const nextItemByKey = new Map<VirtualItemKey, T>();
		const keys = new Array<VirtualItemKey>(n);
		const canReuseMeasured = this.measuredWidth === width;

		for (let i = 0; i < n; i++) {
			const item = items[i]!;
			const key = this.currentItemKey(item, i);
			keys[i] = key;
			nextKeyToIndex.set(key, i);
			nextItemByKey.set(key, item);
			if (this.prevItemByKey.has(key) && !Object.is(this.prevItemByKey.get(key), item)) {
				this.measuredHeightByKey.delete(key);
				this.searchCacheByKey.delete(key);
			}
			const known = canReuseMeasured ? this.measuredHeightByKey.get(key) : undefined;
			if (known !== undefined) {
				this.heights[i] = known;
				this.measured[i] = 1;
			} else {
				this.heights[i] = clampHeight(this.currentEstimateHeight(item, i, width));
				this.measured[i] = 0;
			}
		}

		for (const key of this.measuredHeightByKey.keys()) {
			if (!nextKeyToIndex.has(key)) this.measuredHeightByKey.delete(key);
		}
		for (const key of this.searchCacheByKey.keys()) {
			if (!nextKeyToIndex.has(key)) this.searchCacheByKey.delete(key);
		}

		const bit = this.bit;
		const heights = this.heights;
		bit.fill(0, 0, n + 1);
		for (let i = 1; i <= n; i++) {
			bit[i] = bit[i]! + heights[i - 1]!;
			const parent = i + (i & -i);
			if (parent <= n) bit[parent] = bit[parent]! + bit[i]!;
		}

		this.keys = keys;
		this.keyToIndex = nextKeyToIndex;
		this.prevItemByKey = nextItemByKey;
		this.indexedWidth = width;
		this.indexDirty = false;
	}

	private bitSum(count: number): number {
		let sum = 0;
		for (let i = count; i > 0; i -= i & -i) sum += this.bit[i]!;
		return sum;
	}

	private setMeasuredHeight(index: number, key: VirtualItemKey, height: number): boolean {
		const prev = this.heights[index]!;
		this.measured[index] = 1;
		this.measuredHeightByKey.set(key, height);
		const delta = height - prev;
		if (delta === 0) return false;
		this.heights[index] = height;
		const n = this.currentItems.length;
		for (let i = index + 1; i <= n; i += i & -i) this.bit[i] = this.bit[i]! + delta;
		return true;
	}

	private placeVirtualChildren(innerWidth: number, rectHeight: number, left: number, top: number): void {
		const node = this[layoutSymbol];
		const ctrl = this[scrollControlSymbol];
		this.currentGap = Math.max(0, Math.trunc(node.style.gap ?? 0));
		const insets = insetsOf(node.style);
		const pending = ctrl.consumePending();
		if (pending.scrollToBottom) {
			this.virtualPendingBottom = true;
			this.pendingScrollToIndex = undefined;
			this.explicitUnmeasuredTop = undefined;
			this.pendingRelativeStep = undefined;
		} else if (pending.explicitTop && ctrl.isStick()) {
			ctrl.setFollowingBottom(false);
		}

		if (innerWidth <= 0) {
			const detached = this.unmountAll();
			const metrics = this[scrollMetricsSymbol];
			metrics.contentWidth = 0;
			metrics.contentHeight = 0;
			metrics.viewportWidth = 0;
			metrics.viewportHeight = 0;
			if (detached) leaveTopLayerIfRemoved(rootOf(this));
			return;
		}

		const widthChanged = this.lastLayoutWidth !== -1 && innerWidth !== this.lastLayoutWidth;
		let resizeAnchor: TopAnchor | undefined;
		if (widthChanged) {
			if (
				!this.pendingScrollToIndex &&
				!this.virtualPendingBottom &&
				!(ctrl.isStick() && ctrl.isFollowingBottom()) &&
				this.explicitUnmeasuredTop === undefined &&
				!this.pendingRelativeStep
			) {
				resizeAnchor = this.topAnchor;
			}
			this.measuredHeightByKey.clear();
			this.searchCacheByKey.clear();
			this.measuredWidth = innerWidth;
			this.renderGeneration++;
			this.indexDirty = true;
		} else if (this.measuredWidth === -1) {
			this.measuredWidth = innerWidth;
		}
		this.lastLayoutWidth = innerWidth;
		this[scrollMetricsSymbol].viewportWidth = this.contentWidth(node.rect.width);
		this.ensureIndex(innerWidth);

		const n = this.currentItems.length;
		const viewportHeight = Math.max(0, rectHeight - scrollbarRows(this));
		this[scrollMetricsSymbol].viewportHeight = viewportHeight;
		const shownHeight = Math.max(0, viewportHeight - insets.top - insets.bottom);

		if (n === 0 || this.currentRenderItem === null) {
			const detached = this.unmountAll();
			this.pendingScrollToIndex = undefined;
			this.virtualPendingBottom = false;
			this.explicitUnmeasuredTop = undefined;
			this.pendingRelativeStep = undefined;
			if (n === 0) this.topAnchor = undefined;
			ctrl.finishVirtualLayout(0, insets.top + this.getItemOffset(n) + insets.bottom, rectHeight);
			if (detached) leaveTopLayerIfRemoved(rootOf(this));
			return;
		}

		if (!widthChanged && this.mountedByKey.size > 0) {
			this.measureDirtyMountedItems(innerWidth);
		}

		if (this.pendingRelativeStep) {
			this.resolvePendingRelativeStep(this.pendingRelativeStep, innerWidth, shownHeight);
			this.pendingRelativeStep = undefined;
		}

		const selRange = this.activeSelectionIndexRange();
		let desiredTop = Math.max(0, this.scrollTop);
		let prevWinStart = -1;
		let prevWinEnd = -1;
		let desiredIndices: number[] = [];

		const maxRounds = Math.min(
			n + 2,
			Math.max(MAX_CONVERGENCE_ROUNDS, shownHeight + this.currentOverscan * 2 + 8),
		);
		let lastHeightChanged = false;
		for (let round = 0; round < maxRounds; round++) {
			const resolved = this.resolveTargetTop(n, shownHeight, resizeAnchor, ctrl);
			desiredTop = resolved.top;
			const { winStart, winEnd } = this.computeMountWindow(n, desiredTop, shownHeight, resolved.pinnedIndex);
			desiredIndices = buildDesiredIndices(winStart, winEnd, selRange);
			const anyHeightChanged = this.measureDesiredIndices(desiredIndices, innerWidth);

			const settled = this.resolveTargetTop(n, shownHeight, resizeAnchor, ctrl).top;
			const sameWindow = winStart === prevWinStart && winEnd === prevWinEnd;
			desiredTop = settled;
			prevWinStart = winStart;
			prevWinEnd = winEnd;
			lastHeightChanged = anyHeightChanged;
			if (!anyHeightChanged && sameWindow) break;
		}

		if (lastHeightChanged) {
			const finalResolved = this.resolveTargetTop(n, shownHeight, resizeAnchor, ctrl);
			desiredTop = finalResolved.top;
			const { winStart, winEnd } = this.computeMountWindow(n, desiredTop, shownHeight, finalResolved.pinnedIndex);
			desiredIndices = buildDesiredIndices(winStart, winEnd, selRange);
			this.measureDesiredIndices(desiredIndices, innerWidth);
			desiredTop = this.resolveTargetTop(n, shownHeight, resizeAnchor, ctrl).top;
		}

		const detached = this.commitMountedChildren(desiredIndices);
		node.flowWidth = -1;
		const children = node.children;
		for (let k = 0; k < desiredIndices.length; k++) {
			const idx = desiredIndices[k]!;
			const child = children[k]!;
			const childNode = child[layoutSymbol];
			if (!childNode.inFlow) {
				if (!childNode.topLayer && !childNode.placedAbsolutely) clearLayout(child);
				continue;
			}
			const childWidth = columnChildWidth(child, innerWidth);
			const y = top + this.getItemOffset(idx);
			const h = this.heights[idx]!;
			if (placeElement(child, left, y, childWidth, h)) {
				node.firstDirtyChild = Math.min(node.firstDirtyChild, k);
			}
		}

		const totalItemsHeight = this.getItemOffset(n);
		const contentHeight = insets.top + totalItemsHeight + insets.bottom;
		const finalMaxTop = Math.max(0, totalItemsHeight - shownHeight);

		if (this.pendingScrollToIndex !== undefined) {
			this.pendingScrollToIndex = undefined;
			if (ctrl.isStick()) ctrl.setFollowingBottom(!this.followSuppressed && desiredTop >= finalMaxTop);
		} else if (this.virtualPendingBottom) {
			this.virtualPendingBottom = false;
			desiredTop = finalMaxTop;
			if (ctrl.isStick()) ctrl.setFollowingBottom(true);
		} else if (ctrl.isStick() && ctrl.isFollowingBottom()) {
			desiredTop = finalMaxTop;
		} else if (this.explicitUnmeasuredTop !== undefined) {
			this.explicitUnmeasuredTop = undefined;
			if (ctrl.isStick()) ctrl.setFollowingBottom(!this.followSuppressed && desiredTop >= finalMaxTop);
		} else if (ctrl.isStick() && !this.followSuppressed && desiredTop >= finalMaxTop) {
			ctrl.setFollowingBottom(true);
		}

		ctrl.finishVirtualLayout(desiredTop, contentHeight, rectHeight);

		if (ctrl.isStick() && ctrl.isFollowingBottom()) {
			this.topAnchor = undefined;
		} else {
			this.captureTopAnchor(this.scrollTop);
		}

		if (detached) leaveTopLayerIfRemoved(rootOf(this));
	}

	private measureDesiredIndices(desiredIndices: readonly number[], innerWidth: number): boolean {
		let anyHeightChanged = false;
		for (let k = 0; k < desiredIndices.length; k++) {
			const idx = desiredIndices[k]!;
			const key = this.keys[idx]!;
			const entry = this.ensureMounted(idx, key);
			const childNode = entry.element[layoutSymbol];
			const h = childNode.inFlow ? flowHeight(entry.element, columnChildWidth(entry.element, innerWidth)) : 0;
			if (this.measured[idx] === 0 || this.heights[idx] !== h) {
				if (this.setMeasuredHeight(idx, key, h)) {
					anyHeightChanged = true;
					this.searchCacheByKey.delete(key);
					this.contentVersion++;
				}
			}
		}
		return anyHeightChanged;
	}

	private measureDirtyMountedItems(innerWidth: number): void {
		for (const [key, entry] of this.mountedByKey) {
			const idx = this.keyToIndex.get(key);
			if (idx === undefined) continue;
			const item = this.currentItems[idx]!;
			if (entry.renderedGen !== this.renderGeneration || entry.index !== idx || !Object.is(entry.item, item)) {
				this.syncMountedEntry(entry, item, idx, key);
			}
			const childNode = entry.element[layoutSymbol];
			if (this.measured[idx] === 0 || needsLayout(childNode)) {
				const h = childNode.inFlow ? flowHeight(entry.element, columnChildWidth(entry.element, innerWidth)) : 0;
				if (this.setMeasuredHeight(idx, key, h)) {
					this.searchCacheByKey.delete(key);
					this.contentVersion++;
				}
			}
		}
	}

	private resolveTargetTop(
		n: number,
		shownHeight: number,
		resizeAnchor: TopAnchor | undefined,
		ctrl: (typeof this)[typeof scrollControlSymbol],
	): { readonly top: number; readonly pinnedIndex: number | undefined } {
		const maxTop = Math.max(0, this.getItemOffset(n) - shownHeight);
		if (this.pendingScrollToIndex !== undefined) {
			const idx = Math.max(0, Math.min(n - 1, this.pendingScrollToIndex.index));
			const itemStart = this.getItemOffset(idx);
			const itemH = this.heights[idx]!;
			const base = scrollTarget(
				this.pendingScrollToIndex.block,
				this.pendingScrollToIndex.originTop,
				itemStart,
				itemH,
				shownHeight,
			);
			return {
				top: Math.max(0, Math.min(maxTop, base + this.pendingScrollToIndex.offset)),
				pinnedIndex: idx,
			};
		}
		if (this.virtualPendingBottom || (ctrl.isStick() && ctrl.isFollowingBottom())) {
			return { top: maxTop, pinnedIndex: n - 1 };
		}
		if (resizeAnchor !== undefined) {
			const byKey = this.keyToIndex.get(resizeAnchor.key);
			const idx = byKey ?? Math.min(resizeAnchor.index, n - 1);
			const curH = this.heights[idx]!;
			const mapped =
				byKey === undefined
					? 0
					: curH > 0 && resizeAnchor.itemHeight > 0
						? Math.min(curH - 1, Math.round((resizeAnchor.offsetInItem * curH) / resizeAnchor.itemHeight))
						: 0;
			return { top: Math.max(0, Math.min(maxTop, this.getItemOffset(idx) + mapped)), pinnedIndex: idx };
		}
		if (this.explicitUnmeasuredTop !== undefined) {
			return { top: Math.max(0, Math.min(maxTop, this.explicitUnmeasuredTop)), pinnedIndex: undefined };
		}
		if (this.topAnchor !== undefined) {
			const byKey = this.keyToIndex.get(this.topAnchor.key);
			if (byKey !== undefined) {
				const curH = this.heights[byKey]!;
				const maxInItem = byKey < n - 1 ? Math.max(0, curH + this.currentGap - 1) : Math.max(0, curH - 1);
				const inItem = Math.min(this.topAnchor.offsetInItem, maxInItem);
				return { top: Math.max(0, Math.min(maxTop, this.getItemOffset(byKey) + inItem)), pinnedIndex: byKey };
			}
			const fallbackIdx = Math.min(this.topAnchor.index, n - 1);
			return { top: Math.max(0, Math.min(maxTop, this.getItemOffset(fallbackIdx))), pinnedIndex: fallbackIdx };
		}
		return { top: Math.max(0, Math.min(maxTop, this.scrollTop)), pinnedIndex: undefined };
	}

	private computeMountWindow(
		n: number,
		desiredTop: number,
		shownHeight: number,
		pinnedIndex: number | undefined,
	): { readonly winStart: number; readonly winEnd: number } {
		const firstVis = this.indexAtOffset(desiredTop);
		const lastVis = this.indexAtOffset(Math.max(desiredTop, desiredTop + shownHeight - 1));
		const bufStartOffset = Math.max(0, desiredTop - this.currentOverscan);
		const bufEndOffset = Math.max(0, desiredTop + shownHeight + this.currentOverscan - 1);

		let winStart = Math.min(this.indexAtOffset(bufStartOffset), Math.max(0, firstVis - 1));
		if (pinnedIndex !== undefined) winStart = Math.min(winStart, Math.max(0, pinnedIndex - 1));
		while (winStart > 0 && this.getItemOffset(winStart) === this.getItemOffset(winStart - 1)) winStart--;

		let winEnd = Math.max(this.indexAtOffset(bufEndOffset), Math.min(n - 1, lastVis + 1));
		if (pinnedIndex !== undefined) winEnd = Math.max(winEnd, Math.min(n - 1, pinnedIndex + 1));
		const endReach = desiredTop + shownHeight + this.currentOverscan;
		while (winEnd + 1 < n && this.heights[winEnd + 1] === 0 && this.getItemOffset(winEnd + 1) <= endReach) {
			winEnd++;
		}

		return { winStart, winEnd };
	}

	private resolvePendingRelativeStep(step: PendingRelativeStep, innerWidth: number, shownHeight: number): void {
		const n = this.currentItems.length;
		const baseIdx = this.keyToIndex.get(step.baseKey) ?? Math.min(step.baseIndex, n - 1);
		if (step.deltaRows < 0) {
			let remaining = -step.deltaRows;
			let idx = baseIdx;
			let offsetInItem = step.baseOffsetInItem;
			if (offsetInItem > 0) {
				const take = Math.min(remaining, offsetInItem);
				offsetInItem -= take;
				remaining -= take;
			}
			while (remaining > 0 && idx > 0) {
				idx--;
				const key = this.keys[idx]!;
				const entry = this.ensureMounted(idx, key);
				const childNode = entry.element[layoutSymbol];
				const h = childNode.inFlow ? flowHeight(entry.element, columnChildWidth(entry.element, innerWidth)) : 0;
				this.setMeasuredHeight(idx, key, h);
				const span = h + this.currentGap;
				if (remaining <= span) {
					offsetInItem = span - remaining;
					remaining = 0;
					break;
				}
				remaining -= span;
				offsetInItem = 0;
			}
			this.topAnchor = {
				key: this.keys[idx]!,
				offsetInItem,
				itemHeight: this.heights[idx]!,
				index: idx,
			};
			this.explicitUnmeasuredTop = undefined;
			const maxTop = Math.max(0, this.getItemOffset(n) - shownHeight);
			if (this[scrollControlSymbol].isStick()) {
				this[scrollControlSymbol].setFollowingBottom(this.getItemOffset(idx) + offsetInItem >= maxTop);
			}
			return;
		}

		let remaining = step.deltaRows;
		let idx = baseIdx;
		let offsetInItem = step.baseOffsetInItem;
		while (remaining > 0 && idx + 1 < n) {
			const curSpan = this.heights[idx]! + this.currentGap;
			const availInCur = Math.max(0, curSpan - offsetInItem);
			if (remaining < availInCur) {
				offsetInItem += remaining;
				remaining = 0;
				break;
			}
			remaining -= availInCur;
			idx++;
			offsetInItem = 0;
			const key = this.keys[idx]!;
			const entry = this.ensureMounted(idx, key);
			const childNode = entry.element[layoutSymbol];
			const h = childNode.inFlow ? flowHeight(entry.element, columnChildWidth(entry.element, innerWidth)) : 0;
			this.setMeasuredHeight(idx, key, h);
		}
		if (remaining > 0) {
			offsetInItem = Math.min(this.heights[idx]!, offsetInItem + remaining);
		}
		const maxTop = Math.max(0, this.getItemOffset(n) - shownHeight);
		const landedTop = Math.min(maxTop, this.getItemOffset(idx) + offsetInItem);
		if (this[scrollControlSymbol].isStick() && landedTop >= maxTop) {
			this[scrollControlSymbol].setFollowingBottom(true);
			this.topAnchor = undefined;
		} else {
			this.captureTopAnchor(landedTop);
		}
		this.explicitUnmeasuredTop = undefined;
	}

	private captureTopAnchor(scrollTop: number): void {
		if (this.currentItems.length === 0) {
			this.topAnchor = undefined;
			return;
		}
		const idx = this.indexAtOffset(scrollTop);
		if (idx < 0) {
			this.topAnchor = undefined;
			return;
		}
		this.topAnchor = {
			key: this.keys[idx]!,
			offsetInItem: Math.max(0, scrollTop - this.getItemOffset(idx)),
			itemHeight: this.heights[idx]!,
			index: idx,
		};
	}

	private ensureMounted(index: number, key: VirtualItemKey): MountedEntry<T> {
		const item = this.currentItems[index]!;
		const existing = this.mountedByKey.get(key);
		if (existing) {
			if (
				existing.renderedGen !== this.renderGeneration ||
				existing.index !== index ||
				!Object.is(existing.item, item)
			) {
				this.syncMountedEntry(existing, item, index, key);
			}
			if (existing.element[layoutSymbol].parent === null) {
				existing.element[layoutSymbol].parent = this;
			}
			this.elementToKey.set(existing.element, key);
			this.elementIndex.set(existing.element, index);
			return existing;
		}
		const element = this.currentRenderItem!(item, index);
		if (element[layoutSymbol].parent === null) {
			element[layoutSymbol].parent = this;
		}
		const created: MountedEntry<T> = { element, index, item, renderedGen: this.renderGeneration };
		this.mountedByKey.set(key, created);
		this.elementToKey.set(element, key);
		this.elementIndex.set(element, index);
		return created;
	}

	private syncMountedEntry(entry: MountedEntry<T>, item: T, index: number, key: VirtualItemKey): void {
		const nextElement = this.currentRenderItem!(item, index);
		if (nextElement !== entry.element) {
			entry.element = nextElement;
			if (nextElement[layoutSymbol].parent === null) {
				nextElement[layoutSymbol].parent = this;
			}
		}
		entry.item = item;
		entry.index = index;
		entry.renderedGen = this.renderGeneration;
		this.elementToKey.set(nextElement, key);
		this.elementIndex.set(nextElement, index);
	}

	private commitMountedChildren(desiredIndices: readonly number[]): boolean {
		const nextElements = new Array<Element>(desiredIndices.length);
		const keptKeys = new Set<VirtualItemKey>();
		const usedElements = new Set<Element>();

		for (let k = 0; k < desiredIndices.length; k++) {
			const idx = desiredIndices[k]!;
			const key = this.keys[idx]!;
			keptKeys.add(key);
			const entry = this.mountedByKey.get(key)!;
			const el = entry.element;
			if (el.parent && el.parent !== this) detach(el, false);
			nextElements[k] = el;
			usedElements.add(el);
			this.elementToKey.set(el, key);
			this.elementIndex.set(el, idx);
		}

		let detachedAny = false;
		for (const [key, entry] of this.mountedByKey) {
			if (keptKeys.has(key)) continue;
			this.mountedByKey.delete(key);
			if (!usedElements.has(entry.element) && entry.element[layoutSymbol].parent === this) {
				entry.element[layoutSymbol].parent = null;
				clearLayout(entry.element);
				detachedAny = true;
			}
		}

		const children = ensureChildArray(this);
		let sameOrder = children.length === nextElements.length;
		if (sameOrder) {
			for (let k = 0; k < nextElements.length; k++) {
				if (children[k] !== nextElements[k]) {
					sameOrder = false;
					break;
				}
			}
		}
		if (!sameOrder) {
			for (const oldChild of children) {
				if (!usedElements.has(oldChild) && oldChild[layoutSymbol].parent === this) {
					oldChild[layoutSymbol].parent = null;
					clearLayout(oldChild);
					detachedAny = true;
				}
			}
			children.length = 0;
			for (let k = 0; k < nextElements.length; k++) {
				const el = nextElements[k]!;
				children.push(el);
				el[layoutSymbol].parent = this;
				markContainsPolled(this, el);
			}
			recountChildren(this);
		}
		return detachedAny;
	}

	private unmountAll(): boolean {
		let detachedAny = false;
		for (const entry of this.mountedByKey.values()) {
			if (entry.element[layoutSymbol].parent === this) {
				entry.element[layoutSymbol].parent = null;
				clearLayout(entry.element);
				detachedAny = true;
			}
		}
		this.mountedByKey.clear();
		const children = this[layoutSymbol].children;
		if (children.length > 0) {
			for (const child of children) {
				if (child[layoutSymbol].parent === this) {
					child[layoutSymbol].parent = null;
					clearLayout(child);
					detachedAny = true;
				}
			}
			ensureChildArray(this).length = 0;
			recountChildren(this);
		}
		return detachedAny;
	}

	private activeSelectionIndexRange(): { readonly min: number; readonly max: number } | undefined {
		const doc = documentOf(rootOf(this));
		const endpoints = doc?.[selectionEndpointsSymbol]?.();
		if (!endpoints) return undefined;
		const aKey = this.keyOfDescendant(endpoints[0]);
		const bKey = this.keyOfDescendant(endpoints[1]);
		if (aKey === undefined || bKey === undefined) return undefined;
		const aIdx = this.keyToIndex.get(aKey);
		const bIdx = this.keyToIndex.get(bKey);
		if (aIdx === undefined || bIdx === undefined) return undefined;
		return { min: Math.min(aIdx, bIdx), max: Math.max(aIdx, bIdx) };
	}

	private keyOfDescendant(element: Element): VirtualItemKey | undefined {
		let current: Element | null = element;
		while (current && current.parent !== this) current = current.parent;
		return current ? this.elementToKey.get(current) : undefined;
	}

	private visitGapItems(
		fromExclusive: number,
		toExclusive: number,
		visitItem: (element: Element, itemRect: Rect, gapBefore: number) => boolean,
	): number {
		const renderItem = this.currentRenderItem;
		if (!renderItem || toExclusive <= fromExclusive + 1) return this.currentGap;
		const innerWidth = Math.max(1, this.effectiveIndexWidth());
		const gap = this.currentGap;
		let trailingBlankRows = gap;

		for (let idx = fromExclusive + 1; idx < toExclusive; idx++) {
			const item = this.currentItems[idx]!;
			const key = this.keys[idx]!;
			const mounted = this.mountedByKey.get(key);
			if (mounted && mounted.element.parent === this) {
				const rect = mounted.element[layoutSymbol].rect;
				const hadText = visitItem(mounted.element, rect, trailingBlankRows);
				trailingBlankRows = hadText ? gap : trailingBlankRows + rect.height + gap;
				continue;
			}
			withTemporaryText(() => {
				const element = renderItem(item, idx);
				if (element.hidden) {
					trailingBlankRows += gap;
					return;
				}
				const prevParent = element[layoutSymbol].parent;
				const wasUnplaced = element[layoutSymbol].rect === EMPTY_RECT;
				try {
					withStandaloneLayout(element, innerWidth, (itemRect) => {
						element[layoutSymbol].parent = this;
						const hadText = visitItem(element, itemRect, trailingBlankRows);
						trailingBlankRows = hadText ? gap : trailingBlankRows + itemRect.height + gap;
					});
				} finally {
					element[layoutSymbol].parent = prevParent;
					if (wasUnplaced) clearLayout(element);
				}
			});
		}
		return trailingBlankRows;
	}

	private readAllForSearch<Cached>(visit: VirtualSearchItemVisit<Cached>): void {
		const innerWidth = this.effectiveIndexWidth();
		if (innerWidth <= 0) return;
		this.ensureIndex(innerWidth);
		const n = this.currentItems.length;
		const renderItem = this.currentRenderItem;
		if (n === 0 || !renderItem) return;

		const insets = insetsOf(this[layoutSymbol].style);
		const left = insets.left;
		let anyHeightBackfilled = false;

		for (let idx = 0; idx < n; idx++) {
			const item = this.currentItems[idx]!;
			const key = this.keys[idx]!;
			const offset = this.getItemOffset(idx);
			const mounted = this.mountedByKey.get(key);

			if (mounted && mounted.element.parent === this) {
				const payload = visit.onMounted(idx, offset, left, innerWidth, mounted.element);
				this.searchCacheByKey.set(key, {
					width: innerWidth,
					item,
					stamp: buildSubtreeStamp(mounted.element, innerWidth),
					height: this.heights[idx]!,
					payload,
				});
				continue;
			}

			withTemporaryText(() => {
				const element = renderItem(item, idx);
				const cached = this.searchCacheByKey.get(key);
				if (
					cached &&
					cached.width === innerWidth &&
					Object.is(cached.item, item) &&
					matchesSubtreeStamp(element, innerWidth, cached.stamp)
				) {
					if (this.setMeasuredHeight(idx, key, cached.height)) anyHeightBackfilled = true;
					cached.payload = visit.onCached(idx, this.getItemOffset(idx), left, innerWidth, cached.payload as Cached);
					return;
				}
				if (element.hidden) {
					if (this.setMeasuredHeight(idx, key, 0)) anyHeightBackfilled = true;
					const payload = visit.onStandalone(idx, this.getItemOffset(idx), left, innerWidth, element, EMPTY_RECT);
					this.searchCacheByKey.set(key, {
						width: innerWidth,
						item,
						stamp: HIDDEN_STAMP,
						height: 0,
						payload,
					});
					return;
				}
				const wasUnplaced = element[layoutSymbol].rect === EMPTY_RECT;
				try {
					withStandaloneLayout(element, innerWidth, (itemRect) => {
						if (this.setMeasuredHeight(idx, key, itemRect.height)) anyHeightBackfilled = true;
						const exactOffset = this.getItemOffset(idx);
						const payload = visit.onStandalone(idx, exactOffset, left, innerWidth, element, itemRect);
						this.searchCacheByKey.set(key, {
							width: innerWidth,
							item,
							stamp: buildSubtreeStamp(element, innerWidth),
							height: itemRect.height,
							payload,
						});
					});
				} finally {
					if (wasUnplaced) clearLayout(element);
				}
			});
		}

		if (anyHeightBackfilled) {
			const ctrl = this[scrollControlSymbol];
			const shownHeight = Math.max(0, this[scrollMetricsSymbol].viewportHeight - insets.top - insets.bottom);
			const totalContentHeight = insets.top + this.getItemOffset(n) + insets.bottom;
			const settledTop = this.resolveTargetTop(n, shownHeight, undefined, ctrl).top;
			ctrl.syncScrollTop(settledTop, totalContentHeight);
			invalidateLayout(this);
		}
	}
}

const STAMP_HIDDEN = 0;
const STAMP_BOX = 1;
const STAMP_BOX_END = 2;
const STAMP_TEXT = 3;
const STAMP_IMAGE = 4;
const STAMP_ANSI = 5;
const STAMP_CANVAS = 6;
const HIDDEN_STAMP: readonly unknown[] = Object.freeze([STAMP_HIDDEN]);

function boxBorderBits(box: Box): number {
	const { style } = box[layoutSymbol];
	if (
		style.borderStyle === undefined &&
		style.borderTopStyle === undefined &&
		style.borderRightStyle === undefined &&
		style.borderBottomStyle === undefined &&
		style.borderLeftStyle === undefined
	) {
		return 0;
	}
	const borders = bordersOf(style);
	return borders.top | (borders.right << 1) | (borders.bottom << 2) | (borders.left << 3);
}

function packBoxMetrics(box: Box): number {
	const { style } = box[layoutSymbol];
	const rowBit = style.flexDirection === "row" ? 1 : 0;
	return (
		boxBorderBits(box) |
		(rowBit << 4) |
		((style.paddingTop ?? 0) << 5) |
		((style.paddingRight ?? 0) << 9) |
		((style.paddingBottom ?? 0) << 13) |
		((style.paddingLeft ?? 0) << 17) |
		((style.gap ?? 0) << 21)
	);
}

function packTextFlags(block: TextBlock): number {
	const { style } = block[layoutSymbol];
	return (style.textWrap === "nowrap" ? 1 : 0) | (style.textOverflow === "ellipsis" ? 2 : 0);
}

function buildSubtreeStamp(root: Element, innerWidth: number): readonly unknown[] {
	if (root[layoutSymbol].hidden || root[layoutSymbol].topLayer) return HIDDEN_STAMP;
	const out: unknown[] = [];
	appendSubtreeStamp(root, innerWidth, out);
	return out;
}

function appendSubtreeStamp(element: Element, width: number, out: unknown[]): void {
	const node = element[layoutSymbol];
	const { style } = node;
	if (element instanceof Box) {
		const scrollKey = element instanceof ScrollView ? element.scrollTop * 4096 + element.scrollLeft : -1;
		out.push(STAMP_BOX, packBoxMetrics(element), style.width, style.height, scrollKey);
		const insets = insetsOf(style);
		const childWidth = Math.max(1, (style.width ?? width) - insets.left - insets.right);
		for (const child of node.children) {
			const childNode = child[layoutSymbol];
			if (childNode.hidden || childNode.topLayer) continue;
			appendSubtreeStamp(child, childWidth, out);
		}
		out.push(STAMP_BOX_END);
		return;
	}
	if (element instanceof TextBlock) {
		out.push(STAMP_TEXT, element, textChangesOf(element), packTextFlags(element), style.width, style.height);
		return;
	}
	if (element instanceof Image) {
		const alt = element.naturalWidth === 0 ? element.alt : "";
		out.push(STAMP_IMAGE, alt, style.width, style.height, style.maxWidth, style.maxHeight);
		return;
	}
	if (element instanceof AnsiComponentElement) {
		element[hooksSymbol].beforePoll?.();
		out.push(STAMP_ANSI, element[linesAtSymbol](Math.max(1, style.width ?? width)));
		return;
	}
	if (canvasHooksOf(element)) {
		out.push(STAMP_CANVAS, element, style.width, style.height);
	}
}

function sameAnsiLines(a: readonly string[], b: readonly string[]): boolean {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

function matchesSubtreeStamp(root: Element, innerWidth: number, stamp: readonly unknown[]): boolean {
	if (root[layoutSymbol].hidden || root[layoutSymbol].topLayer) {
		return stamp.length === 1 && stamp[0] === STAMP_HIDDEN;
	}
	const cursor = { index: 0 };
	return matchNodeStamp(root, innerWidth, stamp, cursor) && cursor.index === stamp.length;
}

function matchNodeStamp(
	element: Element,
	width: number,
	stamp: readonly unknown[],
	cursor: { index: number },
): boolean {
	const node = element[layoutSymbol];
	const { style } = node;
	if (element instanceof Box) {
		if (cursor.index + 5 > stamp.length || stamp[cursor.index] !== STAMP_BOX) return false;
		const scrollKey = element instanceof ScrollView ? element.scrollTop * 4096 + element.scrollLeft : -1;
		if (
			stamp[cursor.index + 1] !== packBoxMetrics(element) ||
			stamp[cursor.index + 2] !== style.width ||
			stamp[cursor.index + 3] !== style.height ||
			stamp[cursor.index + 4] !== scrollKey
		) {
			return false;
		}
		cursor.index += 5;
		const insets = insetsOf(style);
		const childWidth = Math.max(1, (style.width ?? width) - insets.left - insets.right);
		for (const child of node.children) {
			const childNode = child[layoutSymbol];
			if (childNode.hidden || childNode.topLayer) continue;
			if (!matchNodeStamp(child, childWidth, stamp, cursor)) return false;
		}
		if (cursor.index >= stamp.length || stamp[cursor.index] !== STAMP_BOX_END) return false;
		cursor.index += 1;
		return true;
	}
	if (element instanceof TextBlock) {
		if (cursor.index + 6 > stamp.length || stamp[cursor.index] !== STAMP_TEXT) return false;
		const prevBlock = stamp[cursor.index + 1] as TextBlock;
		const prevChanges = stamp[cursor.index + 2] as number;
		const sameText =
			element === prevBlock
				? textChangesOf(element) === prevChanges
				: element.children.length === 0 &&
					prevBlock.children.length === 0 &&
					element.textContent === prevBlock.textContent;
		if (
			!sameText ||
			stamp[cursor.index + 3] !== packTextFlags(element) ||
			stamp[cursor.index + 4] !== style.width ||
			stamp[cursor.index + 5] !== style.height
		) {
			return false;
		}
		cursor.index += 6;
		return true;
	}
	if (element instanceof Image) {
		if (cursor.index + 6 > stamp.length || stamp[cursor.index] !== STAMP_IMAGE) return false;
		const alt = element.naturalWidth === 0 ? element.alt : "";
		if (
			stamp[cursor.index + 1] !== alt ||
			stamp[cursor.index + 2] !== style.width ||
			stamp[cursor.index + 3] !== style.height ||
			stamp[cursor.index + 4] !== style.maxWidth ||
			stamp[cursor.index + 5] !== style.maxHeight
		) {
			return false;
		}
		cursor.index += 6;
		return true;
	}
	if (element instanceof AnsiComponentElement) {
		if (cursor.index + 2 > stamp.length || stamp[cursor.index] !== STAMP_ANSI) return false;
		element[hooksSymbol].beforePoll?.();
		const lines = element[linesAtSymbol](Math.max(1, style.width ?? width));
		if (!sameAnsiLines(lines, stamp[cursor.index + 1] as readonly string[])) return false;
		cursor.index += 2;
		return true;
	}
	if (canvasHooksOf(element)) {
		if (cursor.index + 4 > stamp.length || stamp[cursor.index] !== STAMP_CANVAS) return false;
		if (
			stamp[cursor.index + 1] !== element ||
			stamp[cursor.index + 2] !== style.width ||
			stamp[cursor.index + 3] !== style.height
		) {
			return false;
		}
		cursor.index += 4;
		return true;
	}
	return true;
}

function buildDesiredIndices(
	winStart: number,
	winEnd: number,
	selRange: { readonly min: number; readonly max: number } | undefined,
): number[] {
	if (!selRange) {
		const len = winEnd - winStart + 1;
		const out = new Array<number>(len);
		for (let i = 0; i < len; i++) out[i] = winStart + i;
		return out;
	}
	if (selRange.max - selRange.min <= MAX_CONTIGUOUS_SELECTION_SPAN) {
		const out: number[] = [];
		const firstA = Math.min(winStart, selRange.min);
		const endA = firstA === winStart ? winEnd : selRange.max;
		const firstB = firstA === winStart ? selRange.min : winStart;
		const endB = firstA === winStart ? selRange.max : winEnd;
		if (firstB <= endA + 1) {
			const mergedEnd = Math.max(endA, endB);
			for (let i = firstA; i <= mergedEnd; i++) out.push(i);
			return out;
		}
		for (let i = firstA; i <= endA; i++) out.push(i);
		for (let i = firstB; i <= endB; i++) out.push(i);
		return out;
	}
	const out: number[] = [];
	if (selRange.min < winStart) out.push(selRange.min);
	if (selRange.max < winStart && selRange.max !== selRange.min) out.push(selRange.max);
	for (let i = winStart; i <= winEnd; i++) out.push(i);
	if (selRange.min > winEnd) out.push(selRange.min);
	if (selRange.max > winEnd && selRange.max !== selRange.min) out.push(selRange.max);
	return out;
}
