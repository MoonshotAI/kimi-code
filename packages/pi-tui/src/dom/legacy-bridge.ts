import type { Box as LegacyBox } from "../components/box.ts";
import type { HStack } from "../components/h-stack.ts";
import type { ScrollView as LegacyScrollView } from "../components/scroll-view.ts";
import { allocateStackSizes, type StackSizing, visibleStackEntries } from "../components/stack.ts";
import type { VStack } from "../components/v-stack.ts";
import {
	imageLinesOf,
	type LayoutBox,
	type LayoutFrame,
	type LayoutRenderCache,
	type MeasureContext,
	measureHeight,
	measureWidth,
	naturalLayoutHeight,
	paintBox,
	renderCached,
} from "../layout.ts";
import {
	type BoxLayoutNode,
	getLayoutNode,
	type LayoutNode as LegacyLayoutNode,
	type ScrollLayoutNode,
	type StackLayoutNode,
} from "../layout-node.ts";
import { isImageLine } from "../terminal-image.ts";
import { type Component, isFocusable, SEGMENT_RESET } from "../tui.ts";
import { sliceWithWidth } from "../utils.ts";
import {
	AnsiComponentElement,
	DOM_ELEMENT,
	isDomComponent,
	linesAtSymbol,
	renderedSymbol,
} from "./ansi-component-element.ts";
import { forEachVisibleChild, type TuiDocument } from "./document.ts";
import {
	Box,
	type BoxHooks,
	detach,
	type Element,
	EMPTY_RECT,
	ensureChildArray,
	ensureExtras,
	hooksSymbol,
	insertChild,
	insetsOf,
	invalidateLayout,
	layoutSymbol,
	leaveTopLayerIfRemoved,
	markContainsPolled,
	type Rect,
	recountChildren,
	rootOf,
	type ScrollHooks,
	ScrollView,
	scrollToSymbol,
	type UserSelect,
} from "./element.ts";
import { contentFrame, intersect, intrinsicWidth, layoutDocument, naturalHeight, screenRect } from "./layout.ts";

/**
 * How a projected container measures the height it asks for: by its component, as the legacy layout measures it in a
 * stack or in a box, or by its projected children, when an element tree shows among them.
 */
type MeasureMode = "stack" | "flow" | "children";

type NodeKind = "leaf" | "box" | "vstack" | "hstack" | "scroll" | "mounted";

const FILL: StackSizing = { basis: 0, grow: 1, shrink: 1 };
const AUTO: StackSizing = {};
const NO_LINES: readonly string[] = [];

interface LegacyMeasures {
	render(component: Component, width: number): readonly string[];
	naturalHeight(element: LegacyBoxElement | LegacyScrollElement, width: number): number;
	intrinsicWidth(component: Component, width: number): number;
	scrollLaidOut(element: LegacyScrollElement, contentHeight: number, viewportHeight: number): void;
}

interface Placement {
	readonly definite: boolean;
	readonly insideScroll: boolean;
	readonly measureMode: Exclude<MeasureMode, "children">;
	readonly sizing: StackSizing;
}

interface BridgeNode {
	readonly kind: NodeKind;
	readonly component: Component;
	readonly element: Element;
	readonly children: BridgeNode[];
	paintFrame?: BoxLayoutNode["paintFrame"];
}

export interface LegacyBridgeHost {
	requestViewRender(): void;
}

/**
 * A projected leaf renders through the frame's render cache, shared with the legacy measurements of the boxes around
 * it, and is laid out on every frame, in the order TuiAltScreen renders the components.
 */
class LegacyLeafElement extends AnsiComponentElement {
	private readonly measures: LegacyMeasures;

	constructor(measures: LegacyMeasures, component: Component) {
		super(component);
		this.measures = measures;
		ensureExtras(this[layoutSymbol]).layoutChanges = "volatile";
	}

	override [linesAtSymbol](width: number): readonly string[] {
		return this.measures.render(this.component, width);
	}
}

class LegacyBoxElement extends Box {
	override readonly [hooksSymbol]: BoxHooks = {
		beforeLayout: (rect) => this.collapseChildren(rect),
		naturalHeight: (width) => this.measures.naturalHeight(this, width),
		intrinsicWidth: (width) => this.measures.intrinsicWidth(this.component, width),
		placesInFlow: () => this.flow,
		clipsAtRect: () => this.clipAtRect,
	};
	readonly component: Component;
	readonly kind: "box" | "vstack" | "hstack";
	measureMode: MeasureMode = "flow";
	flow = true;
	sized = false;
	clipAtRect = false;
	private readonly measures: LegacyMeasures;

	constructor(measures: LegacyMeasures, component: Component, kind: LegacyBoxElement["kind"]) {
		super();
		ensureExtras(this[layoutSymbol]).layoutChanges = "volatile";
		this.measures = measures;
		this.component = component;
		this.kind = kind;
	}

	private collapseChildren(rect: Rect): void {
		const { style, children } = this[layoutSymbol];
		const inner = rect.height - (style.paddingTop ?? 0) - (style.paddingBottom ?? 0);
		const collapsed = this.sized && inner <= 0;
		for (const child of children) {
			if (ownedByBridge(child)) child[layoutSymbol].hidden = collapsed;
		}
	}
}

/**
 * Its hooks report the layout to the bridge rather than to ScrollView, so it keeps no scroll metrics and draws no
 * scroll bar of its own: the host draws the bars of legacy scroll views. Its content is laid out at its width, so it
 * does not scroll sideways.
 */
class LegacyScrollElement extends ScrollView {
	override readonly [hooksSymbol]: ScrollHooks = {
		contentWidth: (width) => this.state.getContentWidth(width),
		afterLayout: (contentHeight, viewportHeight) => this.measures.scrollLaidOut(this, contentHeight, viewportHeight),
		naturalHeight: (width) => this.measures.naturalHeight(this, width),
		intrinsicWidth: (width) => this.measures.intrinsicWidth(this.component, width),
		clipsAtRect: () => true,
	};
	readonly component: Component;
	readonly state: LegacyScrollView;
	measureMode: MeasureMode = "flow";
	content: Component;
	frameContext: MeasureContext | undefined;
	contentLinesWidth = 0;
	private readonly measures: LegacyMeasures;

	constructor(measures: LegacyMeasures, component: Component, node: ScrollLayoutNode) {
		super();
		ensureExtras(this[layoutSymbol]).layoutChanges = "volatile";
		this.measures = measures;
		this.component = component;
		this.content = node.component;
		this.state = node.state as LegacyScrollView;
	}

	override get scrollLeft(): number {
		return 0;
	}

	override set scrollLeft(_scrollLeft: number) {}

	override get scrollTop(): number {
		return this.state.scrollTop;
	}

	override set scrollTop(scrollTop: number) {
		this.state.scrollTo(scrollTop);
	}

	override [scrollToSymbol](_scrollLeft: number, scrollTop: number): void {
		this.state.scrollTo(scrollTop);
	}
}

export function scrollViewComponentOf(element: Element): LegacyScrollView | undefined {
	return element instanceof LegacyScrollElement ? element.state : undefined;
}

function measureModeOf({ children }: BridgeNode, placement: Placement): MeasureMode {
	return children.some(showsElementTree) ? "children" : placement.measureMode;
}

/** Whether an element tree shows in the node: the node mounts one, or it is a container measured by its children. */
function showsElementTree({ kind, element }: BridgeNode): boolean {
	if (kind === "mounted") return true;
	if (!(element instanceof LegacyBoxElement || element instanceof LegacyScrollElement)) return false;
	return element.measureMode === "children";
}

/**
 * The height a legacy container asks for when an element tree shows in it: the heights its projected children take in
 * the document, put together as the container puts their lines together when it renders.
 */
function childrenHeight(element: LegacyBoxElement | LegacyScrollElement, width: number): number {
	const { children, style } = element[layoutSymbol];
	const shown = children.filter((child) => child[layoutSymbol].inFlow);
	if (element instanceof LegacyScrollElement) {
		const contentWidth = Math.max(1, element.state.getContentWidth(width));
		return total(shown.map((child) => columnChildHeight(child, contentWidth)));
	}
	const gap = style.gap ?? 0;
	switch (element.kind) {
		case "box": {
			const insets = insetsOf(style);
			const inner = Math.max(1, width - insets.left - insets.right);
			return insets.top + total(shown.map((child) => columnChildHeight(child, inner))) + insets.bottom;
		}
		case "vstack": {
			const heights = shown.map((child) => columnChildHeight(child, width));
			const sizes = allocateStackSizes(shown.map(stackSizingOf), heights, undefined, gap);
			return total(sizes) + Math.max(0, sizes.length - 1) * gap;
		}
		case "hstack": {
			const widths = shown.map((child) => intrinsicWidth(child, width));
			const sizes = allocateStackSizes(shown.map(stackSizingOf), widths, width, gap);
			const heights = shown.map((child, index) => (sizes[index]! > 0 ? naturalHeight(child, sizes[index]!) : 0));
			return Math.max(0, ...heights);
		}
	}
}

function stackSizingOf(child: Element): StackSizing {
	return child[layoutSymbol].extras?.sizing ?? AUTO;
}

function columnChildHeight(child: Element, width: number): number {
	return naturalHeight(child, child[layoutSymbol].style.width ?? width);
}

function total(sizes: readonly number[]): number {
	return sizes.reduce((sum, size) => sum + size, 0);
}

function setChildren(box: Box, nodes: readonly BridgeNode[]): void {
	const children = ensureChildArray(box);
	if (children.length === nodes.length && nodes.every((node, index) => children[index] === node.element)) return;
	let detachedAny = false;
	for (const child of children) {
		if (child[layoutSymbol].parent === box) {
			child[layoutSymbol].parent = null;
			detachedAny = true;
		}
	}
	children.length = 0;
	for (const node of nodes) {
		children.push(node.element);
		node.element[layoutSymbol].parent = box;
		markContainsPolled(box, node.element);
	}
	recountChildren(box);
	box[layoutSymbol].firstDirtyChild = 0;
	invalidateLayout(box);
	if (detachedAny) leaveTopLayerIfRemoved(rootOf(box));
}

function reparent(element: Element, parent: Box | null): void {
	if (element[layoutSymbol].parent === parent) return;
	if (!parent) {
		detach(element);
		return;
	}
	const oldRoot = element.parent ? rootOf(element) : undefined;
	detach(element, false);
	insertChild(parent, element, parent[layoutSymbol].children.length);
	if (oldRoot) leaveTopLayerIfRemoved(oldRoot);
}

class ScrollLayoutBox implements LayoutBox {
	readonly component: Component;
	readonly rect: Rect;
	readonly clip: Rect;
	readonly children: LayoutBox[] = [];
	parent?: LayoutBox;
	readonly layer = 0;
	readonly scrollView: LegacyScrollView;
	private readonly context: MeasureContext | undefined;
	private readonly content: Component;
	private readonly contentWidth: number;
	private readonly mountedContent: Box | undefined;
	private contentLines: readonly string[] | undefined;

	constructor(component: Component, rect: Rect, clip: Rect, element: LegacyScrollElement, contentNode?: BridgeNode) {
		this.component = component;
		this.rect = rect;
		this.clip = clip;
		this.scrollView = element.state;
		this.context = element.frameContext;
		this.content = element.content;
		this.contentWidth = element.contentLinesWidth;
		this.mountedContent = contentNode?.kind === "mounted" ? (contentNode.element as Box) : undefined;
	}

	scrollContentLines(): readonly string[] {
		this.contentLines ??= this.context ? renderCached(this.context, this.content, this.contentWidth) : NO_LINES;
		return this.contentLines;
	}

	scrollImageLines(start: number, end: number): ReadonlyMap<number, string> {
		if (!this.mountedContent) return imageLinesOf(this.scrollContentLines(), start, end);
		const imageLines = new Map<number, string>();
		const contentRect = this.children[0]?.rect;
		if (!contentRect) return imageLines;
		const rows = { ...contentRect, y: contentRect.y + start, height: end - start };
		const search: ImageLineSearch = { imageLines, contentRect };
		forEachVisibleChild(this.mountedContent, contentRect, rows, rows, addAnsiComponentImageLines, search);
		return imageLines;
	}
}

interface ImageLineSearch {
	readonly imageLines: Map<number, string>;
	readonly contentRect: Rect;
}

function addAnsiComponentImageLines(
	element: Element,
	rect: Rect,
	clip: Rect,
	bound: Rect,
	search: ImageLineSearch,
): void {
	if (element instanceof Box) {
		forEachVisibleChild(element, rect, clip, bound, addAnsiComponentImageLines, search);
		return;
	}
	if (!(element instanceof AnsiComponentElement) || clip.x !== rect.x || clip.width !== rect.width) return;
	const { lines, lineOffset } = element[renderedSymbol];
	const { imageLines, contentRect } = search;
	for (let y = clip.y; y < clip.y + clip.height; y++) {
		const line = lines[lineOffset + y - rect.y];
		const row = y - contentRect.y;
		if (!line || imageLines.has(row) || !isImageLine(line)) continue;
		imageLines.set(row, " ".repeat(rect.x - contentRect.x) + line);
	}
}

function layoutBoxOf(
	node: BridgeNode,
	parent: LayoutBox | undefined,
	rect: Rect,
	clip: Rect,
	bound: Rect,
	projected: ReadonlyMap<Element, BridgeNode>,
): LayoutBox {
	if (node.kind === "leaf") return ansiComponentBox(node.element as LegacyLeafElement, rect, clip, parent);
	const box: LayoutBox =
		node.kind === "scroll"
			? new ScrollLayoutBox(node.component, rect, clip, node.element as LegacyScrollElement, node.children[0])
			: { component: node.component, rect, clip, children: [], layer: 0 };
	if (parent) box.parent = parent;
	switch (node.kind) {
		case "mounted":
			forEachVisibleChild(node.element as Box, rect, clip, bound, addAnsiComponentBoxes, { parent: box, projected });
			return box;
		case "box":
			box.paintFrame = node.paintFrame;
			break;
	}
	if (node.children.length === 0) return box;
	const content = contentFrame(node.element as Box, rect, clip);
	for (const child of node.children) {
		const placed = child.element[layoutSymbol].rect;
		if (placed === EMPTY_RECT) continue;
		const childRect = screenRect(content, placed);
		const childClip = intersect(content.clip, childRect);
		if (node.kind !== "hstack" || childRect.width > 0) {
			box.children.push(layoutBoxOf(child, box, childRect, childClip, content.clip, projected));
			continue;
		}
		const insideScroll = (node.element as LegacyBoxElement).clipAtRect;
		const zeroWidth = insideScroll ? childClip : { ...childRect, height: 0 };
		box.children.push({
			component: child.component,
			rect: childRect,
			clip: zeroWidth,
			children: [],
			parent: box,
			layer: 0,
		});
	}
	return box;
}

function ansiComponentBox(element: AnsiComponentElement, rect: Rect, clip: Rect, parent?: LayoutBox): LayoutBox {
	const { lines, lineOffset } = element[renderedSymbol];
	const box: LayoutBox = { component: element.component, rect, clip, children: [], lines, lineOffset, layer: 0 };
	if (parent) box.parent = parent;
	return box;
}

/**
 * The box of the lines of a legacy component in an element tree. The legacy compositor paints the lines of a box from
 * the left edge of its rect to its right edge, so when the element shows only some of its columns, as in a view
 * scrolled sideways, a child box paints those columns instead, and the element's own box only places the pointer
 * events of its component.
 */
function elementLinesBox(element: AnsiComponentElement, rect: Rect, clip: Rect, parent: LayoutBox): LayoutBox {
	if (clip.width <= 0 || (clip.x === rect.x && clip.width === rect.width)) {
		return ansiComponentBox(element, rect, clip, parent);
	}
	const { lines, lineOffset } = element[renderedSymbol];
	const box: LayoutBox = { component: element.component, rect, clip, children: [], parent, lineOffset, layer: 0 };
	const start = clip.x - rect.x;
	const shown: string[] = [];
	for (let y = Math.max(rect.y, clip.y); y < Math.min(rect.y + rect.height, clip.y + clip.height); y++) {
		const index = lineOffset + y - rect.y;
		const line = lines[index];
		// An image cannot be cut. A wide character the left edge cuts leaves its other half blank.
		if (line === undefined || isImageLine(line)) continue;
		const gap = Math.max(0, sliceWithWidth(line, 0, start).width - start);
		shown[index] = " ".repeat(gap) + sliceWithWidth(line, start + gap, clip.width - gap, true).text + SEGMENT_RESET;
	}
	const shownRect = { x: clip.x, y: rect.y, width: clip.width, height: rect.height };
	const shownBox = { component: NO_COMPONENT, rect: shownRect, clip, children: [], lines: shown, lineOffset, layer: 0 };
	box.children.push({ ...shownBox, parent: box });
	return box;
}

interface MountedBoxWalk {
	readonly parent: LayoutBox;
	readonly projected: ReadonlyMap<Element, BridgeNode>;
}

function addAnsiComponentBoxes(
	element: Element,
	rect: Rect,
	clip: Rect,
	bound: Rect,
	walk: MountedBoxWalk,
): void {
	const subNode = walk.projected.get(element);
	if (subNode !== undefined) {
		walk.parent.children.push(layoutBoxOf(subNode, walk.parent, rect, clip, bound, walk.projected));
		return;
	}
	if (element instanceof AnsiComponentElement) {
		walk.parent.children.push(elementLinesBox(element, rect, clip, walk.parent));
	} else if (element instanceof Box) {
		forEachVisibleChild(element, rect, clip, bound, addAnsiComponentBoxes, walk);
	}
}

function syncSlotFlexStyle(slot: AnsiComponentElement, target: Element, parent: Box): void {
	const src = slot[layoutSymbol].style;
	if (ownedByBridge(target)) {
		ensureExtras(target[layoutSymbol]).sizing = undefined;
		const dst = target.style;
		dst.width = src.width;
		dst.height = src.height;
		dst.flexGrow = src.flexGrow;
		dst.flexShrink = src.flexShrink;
		dst.flexBasis = src.flexBasis;
		dst.minWidth = src.minWidth;
		dst.maxWidth = src.maxWidth;
		dst.minHeight = src.minHeight;
		dst.maxHeight = src.maxHeight;
		dst.position = src.position;
		dst.top = src.top;
		dst.right = src.right;
		dst.bottom = src.bottom;
		dst.left = src.left;
		return;
	}
	const row = parent[layoutSymbol].style.flexDirection === "row";
	const basis = src.flexBasis ?? (row ? src.width : src.height);
	const minSize = row ? src.minWidth : src.minHeight;
	const maxSize = row ? src.maxWidth : src.maxHeight;
	if (
		basis === undefined &&
		src.flexGrow === undefined &&
		src.flexShrink === undefined &&
		minSize === undefined &&
		maxSize === undefined
	) {
		if (target[layoutSymbol].extras) target[layoutSymbol].extras.sizing = undefined;
		return;
	}
	const own = target[layoutSymbol].style;
	ensureExtras(target[layoutSymbol]).sizing = {
		basis: basis ?? own.flexBasis,
		grow: src.flexGrow ?? own.flexGrow,
		shrink: src.flexShrink ?? own.flexShrink,
		minSize: minSize ?? (row ? own.minWidth : own.minHeight),
		maxSize: maxSize ?? (row ? own.maxWidth : own.maxHeight),
	};
}

function ownedByBridge(element: Element): boolean {
	return (
		element instanceof LegacyLeafElement ||
		element instanceof LegacyBoxElement ||
		element instanceof LegacyScrollElement
	);
}

function unmount(box: Element): void {
	const node = box[layoutSymbol];
	if (node.extras) node.extras.sizing = undefined;
	if (node.parent && ownedByBridge(node.parent)) detach(box);
}

/** Projects the tree the bridge attached, starting from where the document root puts its children. */
function rootBoxOf(documentRoot: Box, root: BridgeNode, projected: ReadonlyMap<Element, BridgeNode>): LayoutBox {
	const placed = root.element[layoutSymbol].rect;
	if (placed === EMPTY_RECT) return layoutBoxOf(root, undefined, EMPTY_RECT, EMPTY_RECT, EMPTY_RECT, projected);
	const { rect } = documentRoot[layoutSymbol];
	const frame = contentFrame(documentRoot, rect, rect);
	const rootRect = screenRect(frame, placed);
	return layoutBoxOf(root, undefined, rootRect, intersect(frame.clip, rootRect), frame.clip, projected);
}

const NO_COMPONENT: Component = { render: () => NO_LINES, invalidate: () => {} };

export class LegacyComponentBridge implements LegacyMeasures {
	private readonly requestViewRender: () => void;
	private context: MeasureContext = {
		viewport: { width: 0, height: 0 },
		renderCache: new Map(),
		reusableOutput: undefined,
	};
	private nodes = new Map<Component, BridgeNode>();
	private previousNodes = new Map<Component, BridgeNode>();
	private mounted: BridgeNode[] = [];
	private previousMounted: BridgeNode[] = [];
	private slottedNodes = new Map<AnsiComponentElement, BridgeNode>();
	private previousSlottedNodes = new Map<AnsiComponentElement, BridgeNode>();
	private projectedElements = new Map<Element, BridgeNode>();
	private previousProjectedElements = new Set<Element>();
	private focusableBoxes = new Map<Component, Box>();
	private focusableOwners = new Map<Element, Component>();
	private newlyMountedFocusable = new Set<Component>();
	private attached: Element | undefined;
	private primaryScrollView: LegacyScrollView | undefined;
	private primaryElement: LegacyScrollElement | undefined;

	constructor(host: LegacyBridgeHost) {
		this.requestViewRender = () => host.requestViewRender();
	}

	layout(
		document: TuiDocument,
		component: Component | undefined,
		width: number,
		height: number,
		reusableOutput: LayoutRenderCache | undefined,
	): LayoutFrame {
		this.context = { viewport: { width, height }, renderCache: new Map(), reusableOutput };
		this.previousNodes = this.nodes;
		this.nodes = new Map();
		this.previousMounted = this.mounted;
		this.mounted = [];
		this.previousSlottedNodes = this.slottedNodes;
		this.slottedNodes = new Map();
		this.previousProjectedElements = new Set(this.projectedElements.keys());
		this.projectedElements = new Map();
		this.primaryScrollView = undefined;
		this.primaryElement = undefined;
		const root =
			component === undefined
				? undefined
				: this.project(component, { definite: true, insideScroll: false, measureMode: "stack", sizing: FILL });
		this.attachRoot(document.root, root?.element);
		this.unmountRemovedBoxes(document.root);
		const previousFocusable = this.focusableBoxes;
		this.focusableBoxes = new Map();
		this.focusableOwners = new Map();
		this.newlyMountedFocusable.clear();
		for (const node of this.mounted) this.indexFocusable(node.component, previousFocusable);
		layoutDocument(document, width, height, reusableOutput === undefined);
		const currentScroller = document.scrollingElement;
		const hasNativeScroller =
			currentScroller !== null &&
			!(currentScroller instanceof LegacyScrollElement) &&
			rootOf(currentScroller) === document.root;
		const foundElement = this.primaryElement as LegacyScrollElement | undefined;
		const foundScrollView = this.primaryScrollView as LegacyScrollView | undefined;
		const useLegacyPrimary =
			foundElement !== undefined && (!hasNativeScroller || foundScrollView?.primary === true);
		if (useLegacyPrimary) {
			document.scrollingElement = foundElement;
		} else if (!hasNativeScroller) {
			document.scrollingElement = null;
		}
		const primaryScrollView = useLegacyPrimary ? foundScrollView : undefined;
		const rootBox: LayoutBox = root
			? rootBoxOf(document.root, root, this.projectedElements)
			: { component: NO_COMPONENT, rect: EMPTY_RECT, clip: EMPTY_RECT, children: [], layer: 0 };
		const lines = Array.from({ length: height }, () => "");
		paintBox(rootBox, lines, width);
		return {
			root: rootBox,
			width,
			height,
			lines,
			...(primaryScrollView === undefined ? {} : { primaryScrollView }),
			renderCache: this.context.renderCache,
		};
	}

	render(component: Component, width: number): readonly string[] {
		return renderCached(this.context, component, width);
	}

	naturalHeight(element: LegacyBoxElement | LegacyScrollElement, width: number): number {
		switch (element.measureMode) {
			case "stack":
				return measureHeight(this.context, element.component, width);
			case "flow":
				return naturalLayoutHeight(this.context, element.component, width);
			case "children":
				return childrenHeight(element, width);
		}
	}

	intrinsicWidth(component: Component, width: number): number {
		return measureWidth(this.context, component, width);
	}

	scrollLaidOut(element: LegacyScrollElement, contentHeight: number, viewportHeight: number): void {
		const { state } = element;
		state.updateLayout(contentHeight, viewportHeight, this.requestViewRender);
		if (state.primary || !this.primaryScrollView) {
			this.primaryScrollView = state;
			this.primaryElement = element;
		}
		element.frameContext = this.context;
		element.contentLinesWidth = state.getContentWidth(element[layoutSymbol].rect.width);
	}

	detach(document: TuiDocument): void {
		for (const [slot, subNode] of this.slottedNodes) {
			slot[layoutSymbol].hidden = false;
			const node = subNode.element[layoutSymbol];
			if (node.extras) node.extras.sizing = undefined;
			if (node.parent) detach(subNode.element);
		}
		this.slottedNodes.clear();
		this.previousSlottedNodes.clear();
		this.projectedElements.clear();
		this.previousProjectedElements.clear();
		this.attachRoot(document.root, undefined);
		this.focusableBoxes.clear();
		this.focusableOwners.clear();
		this.newlyMountedFocusable.clear();
		if (document.scrollingElement instanceof LegacyScrollElement) {
			document.scrollingElement = null;
		}
	}

	/** The element that shows the component in the last frame, if it showed. */
	elementOf(component: Component): Element | undefined {
		return this.nodes.get(component)?.element ?? this.focusableBoxes.get(component);
	}

	/** The nearest projected Focusable DomComponent whose mounted box contains `element` outside the top layer. */
	focusableOwnerOf(element: Element): Component | undefined {
		for (let current: Element | null = element; current; current = current.parent) {
			if (current[layoutSymbol].topLayer) return undefined;
			const owner = this.focusableOwners.get(current);
			if (owner !== undefined) return owner;
		}
		return undefined;
	}

	/** Returns `component`'s box once when its Focusable DomComponent subtree was newly mounted in this frame. */
	consumeNewlyMountedFocusable(component: Component): Box | undefined {
		if (!this.newlyMountedFocusable.delete(component)) return undefined;
		return this.focusableBoxes.get(component);
	}

	private indexFocusable(component: Component, previous: ReadonlyMap<Component, Box>): void {
		if (isFocusable(component) && isDomComponent(component)) {
			const box = component[DOM_ELEMENT]();
			if (box.isConnected && !this.focusableBoxes.has(component)) {
				this.focusableBoxes.set(component, box);
				this.focusableOwners.set(box, component);
				if (previous.get(component) !== box) this.newlyMountedFocusable.add(component);
			}
		}
		const children = (component as { readonly children?: unknown }).children;
		if (Array.isArray(children)) {
			for (const child of children as readonly Component[]) this.indexFocusable(child, previous);
		}
	}

	private attachRoot(parent: Box, element: Element | undefined): void {
		if (this.attached && this.attached !== element) reparent(this.attached, null);
		if (element) reparent(element, parent);
		this.attached = element;
	}

	private unmountRemovedBoxes(documentRoot: Box): void {
		let removed = false;
		for (const [slot, subNode] of this.previousSlottedNodes) {
			if (this.slottedNodes.get(slot)?.element !== subNode.element) {
				if (slot[layoutSymbol].hidden) {
					slot[layoutSymbol].hidden = false;
					invalidateLayout(slot);
				}
				if (this.nodes.get(subNode.component)?.element !== subNode.element) {
					const node = subNode.element[layoutSymbol];
					if (node.extras) node.extras.sizing = undefined;
					if (node.parent) detach(subNode.element);
					removed = true;
				}
			}
		}
		for (const node of this.previousMounted) {
			if (this.nodes.get(node.component)?.element !== node.element) {
				unmount(node.element);
				removed = true;
			}
		}
		if (removed) leaveTopLayerIfRemoved(documentRoot);
	}

	private project(component: Component, placement: Placement): BridgeNode {
		const repeated = this.nodes.has(component);
		const mounted = !repeated && isDomComponent(component) ? component[DOM_ELEMENT]() : undefined;
		const legacy = mounted ? undefined : getLayoutNode(component);
		const node = this.nodeFor(component, legacy, mounted, repeated);
		ensureExtras(node.element[layoutSymbol]).sizing = placement.sizing;
		if (node.kind === "mounted") {
			this.mounted.push(node);
			this.projectMountedSlots(node.element as Box, placement.insideScroll);
			return node;
		}
		node.children.length = 0;
		node.element[layoutSymbol].hidden = false;
		node.element[layoutSymbol].style.userSelect = legacyUserSelect.get(component);
		switch (node.kind) {
			case "leaf":
				break;
			case "box":
				this.projectBox(node, legacy as BoxLayoutNode, placement);
				break;
			case "vstack":
			case "hstack":
				this.projectStack(node, legacy as StackLayoutNode, placement);
				break;
			case "scroll":
				this.projectScroll(node, legacy as ScrollLayoutNode, placement);
				break;
		}
		if (node.element instanceof Box) setChildren(node.element, node.children);
		return node;
	}

	/** Projects legacy layout containers and DomComponents placed in AnsiComponentElement slots inside a mounted Box. */
	private projectMountedSlots(box: Box, insideScroll: boolean): void {
		const rawChildren = box[layoutSymbol].children;
		if (rawChildren.length === 0) return;
		const children = rawChildren.slice();
		for (const child of children) {
			if (child[layoutSymbol].topLayer || ownedByBridge(child) || this.projectedElements.has(child)) continue;
			if (!(child instanceof AnsiComponentElement) && this.previousProjectedElements.has(child)) continue;
			if (child instanceof AnsiComponentElement) {
				if (child[layoutSymbol].hidden && !this.previousSlottedNodes.has(child)) continue;
				if (this.canProjectSlot(child.component, box)) {
					this.projectSlot(child, box, insideScroll);
				}
			} else if (child instanceof Box) {
				this.projectMountedSlots(child, insideScroll || child instanceof ScrollView);
			}
		}
	}

	private canProjectSlot(component: Component, parent: Box): boolean {
		if (this.nodes.has(component)) return false;
		if (isDomComponent(component)) {
			const target = component[DOM_ELEMENT]();
			if (target === parent || target.contains(parent)) return false;
			return target[layoutSymbol].parent === null || this.previousProjectedElements.has(target);
		}
		return getLayoutNode(component) !== undefined;
	}

	private projectSlot(slot: AnsiComponentElement, parent: Box, insideScroll: boolean): void {
		const style = slot[layoutSymbol].style;
		const parentRow = parent[layoutSymbol].style.flexDirection === "row";
		const definite =
			!insideScroll &&
			(style.height !== undefined ||
				typeof style.flexBasis === "number" ||
				(style.flexGrow ?? 0) > 0 ||
				(parentRow && (parent[layoutSymbol].style.alignItems ?? "stretch") === "stretch"));
		const subNode = this.project(slot.component, {
			definite,
			insideScroll,
			measureMode: definite ? "stack" : "flow",
			sizing: definite ? FILL : AUTO,
		});
		syncSlotFlexStyle(slot, subNode.element, parent);
		if (!slot[layoutSymbol].hidden) {
			slot[layoutSymbol].hidden = true;
			invalidateLayout(slot);
		}
		const siblings = ensureChildArray(parent);
		const slotIndex = siblings.indexOf(slot);
		if (siblings[slotIndex + 1] !== subNode.element) {
			const oldRoot = subNode.element.parent ? rootOf(subNode.element) : undefined;
			detach(subNode.element, false);
			insertChild(parent, subNode.element, siblings.indexOf(slot) + 1);
			if (oldRoot) leaveTopLayerIfRemoved(oldRoot);
		}
		markContainsPolled(parent, subNode.element);
		if (ownedByBridge(subNode.element) && this.context.reusableOutput === undefined) {
			invalidateLayout(subNode.element);
		}
		this.slottedNodes.set(slot, subNode);
		this.projectedElements.set(subNode.element, subNode);
	}

	private projectBox(node: BridgeNode, legacy: BoxLayoutNode, placement: Placement): void {
		const element = node.element as LegacyBoxElement;
		const { insets } = legacy;
		const { style } = element[layoutSymbol];
		style.paddingTop = insets.top;
		style.paddingRight = insets.right;
		style.paddingBottom = insets.bottom;
		style.paddingLeft = insets.left;
		const sizedChild = placement.definite && legacy.children.length === 1;
		element.flow = !sizedChild;
		element.sized = placement.definite;
		element.clipAtRect = placement.insideScroll;
		node.paintFrame = legacy.paintFrame;
		for (const child of legacy.children) {
			node.children.push(
				this.project(child, {
					definite: sizedChild,
					insideScroll: placement.insideScroll,
					measureMode: "flow",
					sizing: sizedChild ? FILL : AUTO,
				}),
			);
		}
		element.measureMode = measureModeOf(node, placement);
	}

	private projectStack(node: BridgeNode, legacy: StackLayoutNode, placement: Placement): void {
		const element = node.element as LegacyBoxElement;
		const row = legacy.type === "hstack";
		const { style } = element[layoutSymbol];
		style.gap = legacy.gap;
		if (row) {
			style.flexDirection = "row";
			style.alignItems = legacy.align;
		}
		element.flow = false;
		element.sized = false;
		element.clipAtRect = placement.insideScroll;
		node.paintFrame = undefined;
		for (const entry of visibleStackEntries(legacy.entries, this.context.viewport)) {
			node.children.push(
				this.project(entry.component, {
					definite: true,
					insideScroll: placement.insideScroll,
					measureMode: "stack",
					sizing: entry,
				}),
			);
		}
		element.measureMode = measureModeOf(node, placement);
	}

	private projectScroll(node: BridgeNode, legacy: ScrollLayoutNode, placement: Placement): void {
		const element = node.element as LegacyScrollElement;
		element.content = legacy.component;
		node.children.push(
			this.project(legacy.component, {
				definite: false,
				insideScroll: true,
				measureMode: "flow",
				sizing: AUTO,
			}),
		);
		element.measureMode = measureModeOf(node, placement);
	}

	private nodeFor(
		component: Component,
		legacy: LegacyLayoutNode | undefined,
		mounted: Box | undefined,
		repeated: boolean,
	): BridgeNode {
		const kind: NodeKind = mounted ? "mounted" : (legacy?.type ?? "leaf");
		const previous = repeated ? undefined : this.previousNodes.get(component);
		const node: BridgeNode =
			previous?.kind === kind && (mounted === undefined || previous.element === mounted)
				? previous
				: { kind, component, element: mounted ?? this.createElement(component, legacy), children: [] };
		if (!repeated) this.nodes.set(component, node);
		return node;
	}

	private createElement(component: Component, legacy: LegacyLayoutNode | undefined): Element {
		if (legacy === undefined) return new LegacyLeafElement(this, component);
		if (legacy.type === "scroll") return new LegacyScrollElement(this, component, legacy);
		return new LegacyBoxElement(this, component, legacy.type);
	}
}

type LegacyContainer = LegacyBox | LegacyScrollView | VStack | HStack;

const legacyUserSelect = new WeakMap<Component, UserSelect>();

/**
 * Sets the userSelect style the DOM host gives the box it projects a legacy container (Box, ScrollView, VStack or
 * HStack) onto. TuiAltScreen ignores it.
 */
export function setLegacyUserSelect(component: LegacyContainer, userSelect: UserSelect | undefined): void {
	if (userSelect === undefined) legacyUserSelect.delete(component);
	else legacyUserSelect.set(component, userSelect);
}
