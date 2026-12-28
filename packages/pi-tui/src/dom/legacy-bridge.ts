import type { Box as LegacyBox } from "../components/box.ts";
import type { HStack } from "../components/h-stack.ts";
import type { ScrollView as LegacyScrollView } from "../components/scroll-view.ts";
import { allocateStackSizes, type StackSizing } from "../components/stack.ts";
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
	changingTree,
	detach,
	dropLostFocus,
	type Element,
	EMPTY_RECT,
	ensureChildArray,
	ensureExtras,
	enteredWithObservations,
	hooksSymbol,
	hideFromTopLayer,
	hostOf,
	insertChild,
	insetsOf,
	intersect,
	invalidateLayout,
	layoutSymbol,
	leaveTopLayerIfRemoved,
	leftWithObservations,
	markContainsPolled,
	notifyConnected,
	notifyDisconnected,
	type Rect,
	recountChildren,
	removingChildren,
	reportScrollIfMoved,
	rootOf,
	type ScrollHooks,
	ScrollView,
	scrollLeftSymbol,
	scrollMetricsSymbol,
	scrollTopSymbol,
	syncFocusPath,
	topLayerOf,
	type UserSelect,
} from "./element.ts";
import { contentFrame, intrinsicWidth, layoutDocument, naturalHeight, refreshLayout, screenRect } from "./layout.ts";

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

	/** Hides the elements the bridge made in a box sized to no rows. A stack is never sized: its entries say what shows. */
	private collapseChildren(rect: Rect): void {
		if (!this.sized) return;
		const { style, children } = this[layoutSymbol];
		const collapsed = rect.height - (style.paddingTop ?? 0) - (style.paddingBottom ?? 0) <= 0;
		for (const child of children) {
			if (ownedByBridge(child)) child[layoutSymbol].hidden = collapsed;
		}
	}
}

/**
 * Its hooks report the layout to the bridge rather than to ScrollView, and it draws no scroll bar of its own: the host
 * draws the bars of legacy scroll views. Its content is laid out at its width, so it does not scroll sideways.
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
		const extras = ensureExtras(this[layoutSymbol]);
		extras.layoutChanges = "volatile";
		extras.hideScrollbar = true;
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
		return super.scrollTop;
	}

	override set scrollTop(scrollTop: number) {
		this.state.scrollTo(scrollTop);
	}

	override get [scrollLeftSymbol](): number {
		return 0;
	}

	override get [scrollTopSymbol](): number {
		return this.state.scrollTop;
	}
}

export function scrollViewComponentOf(element: Element): LegacyScrollView | undefined {
	return element instanceof LegacyScrollElement ? element.state : undefined;
}

function measureModeOf(shown: readonly BridgeNode[], placement: Placement): MeasureMode {
	return shown.some(showsElementTree) ? "children" : placement.measureMode;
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

/**
 * Makes the elements of the nodes the children of the box, and adds those that came or went to `moved`: the tree is only
 * partly built, so where they are in the end is known once all of it is.
 */
function setChildren(box: Box, nodes: readonly BridgeNode[], moved: Set<Element>): void {
	const children = ensureChildArray(box);
	if (children.length === nodes.length && nodes.every((node, index) => children[index] === node.element)) return;
	removingChildren(rootOf(box), box, () => true);
	let observed: Set<Element> | undefined;
	for (const child of children) {
		const node = child[layoutSymbol];
		if (node.parent !== box) continue;
		node.parent = null;
		moved.add(child);
		if (node.mayBeObserved || node.mayHoldObserved) (observed ??= new Set()).add(child);
	}
	children.length = 0;
	for (const { element } of nodes) {
		const stays = element[layoutSymbol].parent === null && observed?.has(element) === true;
		children.push(element);
		moved.add(element);
		element[layoutSymbol].parent = box;
		markContainsPolled(box, element);
		if (!stays) enteredWithObservations(element, box);
	}
	if (observed) {
		const root = rootOf(box);
		for (const child of observed) if (child[layoutSymbol].parent === null) leftWithObservations(child, root);
	}
	recountChildren(box);
	box[layoutSymbol].firstDirtyChild = 0;
	invalidateLayout(box);
}

/** Tells an element whether it is in the document now, if that is not what it was told last. */
function syncConnected(element: Element): void {
	const connected = hostOf(element) !== undefined;
	if (connected === element[layoutSymbol].connected) return;
	if (connected) notifyConnected(element);
	else notifyDisconnected(element);
}

function reparent(element: Element, parent: Box | null): void {
	if (element[layoutSymbol].parent === parent) return;
	detach(element);
	if (parent) insertChild(parent, element, parent[layoutSymbol].children.length);
}

/**
 * Drops `element` from the children of `parent`, where it stayed after setChildren moved it into a box of the new
 * tree. The element stays in the document, in the box it moved to.
 */
function forgetMovedChild(parent: Box, element: Element): void {
	const children = ensureChildArray(parent);
	const index = children.indexOf(element);
	if (index === -1) return;
	removingChildren(rootOf(parent), parent, (child) => child === element);
	children.splice(index, 1);
	recountChildren(parent);
	const node = parent[layoutSymbol];
	node.firstDirtyChild = Math.min(node.firstDirtyChild, index);
	invalidateLayout(parent);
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
		this.contentLines ??=
			this.context && !this.mountedContent ? renderCached(this.context, this.content, this.contentWidth) : NO_LINES;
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

function layoutBoxOf(node: BridgeNode, parent: LayoutBox | undefined, rect: Rect, clip: Rect, bound: Rect): LayoutBox {
	if (node.kind === "leaf") return ansiComponentBox(node.element as LegacyLeafElement, rect, clip, parent);
	const box: LayoutBox =
		node.kind === "scroll"
			? new ScrollLayoutBox(node.component, rect, clip, node.element as LegacyScrollElement, node.children[0])
			: { component: node.component, rect, clip, children: [], layer: 0 };
	if (parent) box.parent = parent;
	switch (node.kind) {
		case "mounted":
			forEachVisibleChild(node.element as Box, rect, clip, bound, addAnsiComponentBoxes, box);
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
			box.children.push(layoutBoxOf(child, box, childRect, childClip, content.clip));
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

function addAnsiComponentBoxes(element: Element, rect: Rect, clip: Rect, bound: Rect, parent: LayoutBox): void {
	if (element instanceof AnsiComponentElement) parent.children.push(elementLinesBox(element, rect, clip, parent));
	else if (element instanceof Box) forEachVisibleChild(element, rect, clip, bound, addAnsiComponentBoxes, parent);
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
function rootBoxOf(documentRoot: Box, root: BridgeNode): LayoutBox {
	const placed = root.element[layoutSymbol].rect;
	if (placed === EMPTY_RECT) return layoutBoxOf(root, undefined, EMPTY_RECT, EMPTY_RECT, EMPTY_RECT);
	const { rect } = documentRoot[layoutSymbol];
	const frame = contentFrame(documentRoot, rect, rect);
	const rootRect = screenRect(frame, placed);
	return layoutBoxOf(root, undefined, rootRect, intersect(frame.clip, rootRect), frame.clip);
}

function focusableOwnerIn(component: Component, element: Element): Component | undefined {
	const { children } = component as { readonly children?: unknown };
	for (const child of Array.isArray(children) ? (children as readonly Component[]) : []) {
		const owner = focusableOwnerIn(child, element);
		if (owner) return owner;
	}
	if (!isFocusable(component) || !isDomComponent(component)) return undefined;
	return component[DOM_ELEMENT]().contains(element) ? component : undefined;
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
	private attached: Element | undefined;
	private primaryScrollView: LegacyScrollView | undefined;
	private primaryElement: LegacyScrollElement | undefined;
	private focusMayBeLost = false;
	private readonly moved = new Set<Element>();

	constructor(host: LegacyBridgeHost) {
		this.requestViewRender = () => host.requestViewRender();
	}

	/**
	 * Lays out the document with the tree of `component` in it. A layout that is not `forFrame` is for something that
	 * reads where elements are before the next frame, so what observes sizes and scrolling does not hear of it yet.
	 */
	layout(
		document: TuiDocument,
		component: Component | undefined,
		width: number,
		height: number,
		reusableOutput: LayoutRenderCache | undefined,
		forFrame = true,
	): LayoutFrame {
		this.context = { viewport: { width, height }, renderCache: new Map(), reusableOutput };
		this.previousNodes = this.nodes;
		this.nodes = new Map();
		this.previousMounted = this.mounted;
		this.mounted = [];
		this.primaryScrollView = undefined;
		this.primaryElement = undefined;
		this.focusMayBeLost = false;
		const extras = ensureExtras(document.root[layoutSymbol]);
		extras.size = { width, height };
		const root = changingTree(() => {
			extras.layingOut = true;
			try {
				const projected =
					component === undefined
						? undefined
						: this.project(component, { definite: true, insideScroll: false, measureMode: "stack", sizing: FILL });
				this.attachRoot(document.root, projected?.element);
				this.unmountRemovedBoxes(document.root);
				if (this.focusMayBeLost) dropLostFocus(document.root);
				syncFocusPath(extras);
				// The components' own trees go first, in the order of the document: only those have callbacks to be called.
				for (const { element } of [...this.previousMounted, ...this.mounted]) syncConnected(element);
				for (const element of this.moved) syncConnected(element);
				return projected;
			} finally {
				this.moved.clear();
				extras.layingOut = false;
			}
		});
		if (forFrame) layoutDocument(document, width, height, reusableOutput === undefined);
		else refreshLayout(document, reusableOutput === undefined);
		document.scrollingElement = this.primaryElement ?? null;
		const rootBox: LayoutBox = root
			? rootBoxOf(document.root, root)
			: { component: NO_COMPONENT, rect: EMPTY_RECT, clip: EMPTY_RECT, children: [], layer: 0 };
		const lines = Array.from({ length: height }, () => "");
		paintBox(rootBox, lines, width);
		return {
			root: rootBox,
			width,
			height,
			lines,
			...(this.primaryScrollView === undefined ? {} : { primaryScrollView: this.primaryScrollView }),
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
		const width = state.getContentWidth(element[layoutSymbol].rect.width);
		element.contentLinesWidth = width;
		const metrics = { contentWidth: width, contentHeight, viewportWidth: width, viewportHeight };
		Object.assign(element[scrollMetricsSymbol], metrics);
		reportScrollIfMoved(element);
	}

	/**
	 * Takes the tree out of the document while the screen is stopped. The page did not change, so the focus goes back from
	 * the layers that were open in it as when they close, and is in the same place once the screen starts again.
	 */
	detach(document: TuiDocument): void {
		for (const layer of topLayerOf(document.root).toReversed()) {
			if (this.attached?.contains(layer)) hideFromTopLayer(layer, layer.contains(document.activeElement));
		}
		this.attachRoot(document.root, undefined);
		document.scrollingElement = null;
	}

	/** The element that shows the component, in the layout itself or in another component of it, if one does. */
	elementOf(component: Component): Element | undefined {
		const element = this.nodes.get(component)?.element;
		if (element || !this.attached?.isConnected || !isDomComponent(component)) return element;
		const extras = rootOf(this.attached)[layoutSymbol].extras;
		if (!extras) return undefined;
		const outer = extras.layingOut;
		extras.layingOut = true;
		try {
			const box = component[DOM_ELEMENT]();
			return box.isConnected ? box : undefined;
		} finally {
			extras.layingOut = outer;
		}
	}

	/** The innermost focusable component whose element holds `element`. */
	focusableOwnerOf(element: Element): Component | undefined {
		const node = this.mounted.find((mounted) => mounted.element.contains(element));
		return node && focusableOwnerIn(node.component, element);
	}

	private attachRoot(parent: Box, element: Element | undefined): void {
		const previous = this.attached;
		if (previous && previous !== element) {
			if (previous[layoutSymbol].parent === parent) reparent(previous, null);
			else forgetMovedChild(parent, previous);
		}
		if (element) reparent(element, parent);
		this.attached = element;
	}

	private unmountRemovedBoxes(documentRoot: Box): void {
		let removed = false;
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
		if (node.element instanceof Box) setChildren(node.element, node.children, this.moved);
		return node;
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
		element.measureMode = measureModeOf(node.children, placement);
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
		const shown: BridgeNode[] = [];
		for (const entry of legacy.entries) {
			const child = this.project(entry.component, {
				definite: true,
				insideScroll: placement.insideScroll,
				measureMode: "stack",
				sizing: entry,
			});
			node.children.push(child);
			const visible = entry.visible?.(this.context.viewport) ?? true;
			if (entry.visible) this.showEntry(child.element, visible);
			if (visible) shown.push(child);
		}
		element.measureMode = measureModeOf(shown, placement);
	}

	private showEntry(element: Element, shown: boolean): void {
		const node = element[layoutSymbol];
		if (node.hidden !== shown) return;
		node.hidden = !shown;
		if (!ownedByBridge(element)) invalidateLayout(element);
		if (!shown) this.focusMayBeLost = true;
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
		element.measureMode = measureModeOf(node.children, placement);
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
