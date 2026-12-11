import type { ScrollView as LegacyScrollView } from "../components/scroll-view.ts";
import { visibleStackEntries } from "../components/stack.ts";
import {
	type LayoutRenderCache,
	cursorLineOffset,
	type MeasureContext,
	measureHeight,
	measureWidth,
	naturalLayoutHeight,
	paintLines,
	paintScrollbar,
	renderCached,
} from "../layout.ts";
import {
	type BoxLayoutNode,
	getLayoutNode,
	type LayoutNode as LegacyLayoutNode,
	type ScrollLayoutNode,
	type StackLayoutEntry,
	type StackLayoutNode,
} from "../layout-node.ts";
import type { Component } from "../tui.ts";
import type { TuiDocument } from "./document.ts";
import {
	Box,
	type BoxHooks,
	type BoxStyle,
	CellCanvas,
	type Element,
	type FlexItemStyle,
	hooksSymbol,
	layoutSymbol,
	type Rect,
	type ScrollHooks,
	ScrollView,
} from "./element.ts";
import { layoutDocument } from "./layout.ts";

type MeasureMode = "stack" | "flow";

type NodeKind = "leaf" | "box" | "vstack" | "hstack" | "scroll";

const FILL: FlexItemStyle = { flexBasis: 0, flexGrow: 1, flexShrink: 1 };
const AUTO: FlexItemStyle = {};
const NO_LINES: readonly string[] = [];

interface LegacyMeasures {
	render(component: Component, width: number): readonly string[];
	naturalHeight(component: Component, width: number, mode: MeasureMode): number;
	intrinsicWidth(component: Component, width: number): number;
	scrollLaidOut(element: LegacyScrollElement, contentHeight: number, viewportHeight: number): void;
}

interface Placement {
	readonly definite: boolean;
	readonly insideScroll: boolean;
	readonly measureMode: MeasureMode;
	readonly style: FlexItemStyle;
}

interface BridgeNode {
	readonly kind: NodeKind;
	readonly element: Element;
	readonly children: BridgeNode[];
	paintFrame?: BoxLayoutNode["paintFrame"];
}

/** What one frame rendered, to pass to a later frame whose components did not change. */
export interface LegacyFrame {
	readonly renderCache: LayoutRenderCache;
	readonly primaryScrollView: LegacyScrollView | undefined;
}

export interface LegacyBridgeHost {
	requestViewRender(): void;
}

class LegacyLeafElement extends CellCanvas {
	readonly component: Component;
	lines: readonly string[] = NO_LINES;
	lineOffset = 0;
	private readonly measures: LegacyMeasures;

	constructor(measures: LegacyMeasures, component: Component) {
		super();
		this.measures = measures;
		this.component = component;
	}

	protected override measureWidth(width: number): number {
		return this.measures.intrinsicWidth(this.component, width);
	}

	protected override measureHeight(width: number): number {
		return this.measures.naturalHeight(this.component, width, "flow");
	}

	protected override beforeLayout(rect: Rect): void {
		if (rect.width <= 0) {
			this.lines = NO_LINES;
			this.lineOffset = 0;
			return;
		}
		this.lines = this.measures.render(this.component, rect.width);
		this.lineOffset = cursorLineOffset(this.lines, rect.height);
	}

	protected override paint(): void {}
}

class LegacyBoxElement extends Box {
	override readonly [hooksSymbol]: BoxHooks = {
		beforeLayout: (rect) => this.collapseChildren(rect),
		naturalHeight: (width) => this.measures.naturalHeight(this.component, width, this.measureMode),
		intrinsicWidth: (width) => this.measures.intrinsicWidth(this.component, width),
		placesInFlow: () => this.flow,
		clipsAtRect: () => this.clipAtRect,
	};
	readonly component: Component;
	measureMode: MeasureMode = "flow";
	flow = true;
	sized = false;
	clipAtRect = false;
	private readonly measures: LegacyMeasures;

	constructor(measures: LegacyMeasures, component: Component) {
		super();
		this.measures = measures;
		this.component = component;
	}

	private collapseChildren(rect: Rect): void {
		const { style, children } = this[layoutSymbol];
		const inner = rect.height - (style.paddingTop ?? 0) - (style.paddingBottom ?? 0);
		const collapsed = this.sized && inner <= 0;
		for (const child of children) child[layoutSymbol].hidden = collapsed;
	}
}

class LegacyScrollElement extends ScrollView {
	override readonly [hooksSymbol]: ScrollHooks = {
		contentWidth: (width) => this.state.getContentWidth(width),
		afterLayout: (contentHeight, viewportHeight) => this.measures.scrollLaidOut(this, contentHeight, viewportHeight),
		naturalHeight: (width) => this.measures.naturalHeight(this.component, width, this.measureMode),
		intrinsicWidth: (width) => this.measures.intrinsicWidth(this.component, width),
		clipsAtRect: () => true,
	};
	readonly component: Component;
	readonly state: LegacyScrollView;
	measureMode: MeasureMode = "flow";
	content: Component;
	contentLines: readonly string[] = NO_LINES;
	private readonly measures: LegacyMeasures;

	constructor(measures: LegacyMeasures, component: Component, node: ScrollLayoutNode) {
		super();
		this.measures = measures;
		this.component = component;
		this.content = node.component;
		this.state = node.state as LegacyScrollView;
	}

	override get scrollTop(): number {
		return this.state.scrollTop;
	}

	override set scrollTop(scrollTop: number) {
		this.state.scrollTo(scrollTop);
	}
}

function entryStyle(entry: StackLayoutEntry, row: boolean): FlexItemStyle {
	const read = (get: () => number | "auto" | undefined): PropertyDescriptor => ({
		get,
		enumerable: true,
		configurable: true,
	});
	return Object.defineProperties({} as FlexItemStyle, {
		flexBasis: read(() => entry.basis),
		flexGrow: read(() => entry.grow),
		flexShrink: read(() => entry.shrink),
		[row ? "minWidth" : "minHeight"]: read(() => entry.minSize),
		[row ? "maxWidth" : "maxHeight"]: read(() => entry.maxSize),
	});
}

function applyStyle(element: Element, item: FlexItemStyle, box: BoxStyle): void {
	const target = element[layoutSymbol].style as Record<string, unknown>;
	for (const key of Object.keys(target)) {
		if (!(key in item) && !(key in box)) delete target[key];
	}
	Object.defineProperties(target, Object.getOwnPropertyDescriptors(item));
	Object.assign(target, box);
}

function setChildren(box: Box, nodes: readonly BridgeNode[]): void {
	const children = box[layoutSymbol].children;
	if (children.length === nodes.length && nodes.every((node, index) => children[index] === node.element)) return;
	for (const child of children) {
		if (child[layoutSymbol].parent === box) child[layoutSymbol].parent = null;
	}
	children.length = 0;
	for (const node of nodes) {
		children.push(node.element);
		node.element[layoutSymbol].parent = box;
	}
}

function reparent(element: Element, parent: Box | null): void {
	const current = element[layoutSymbol].parent;
	if (current === parent) return;
	if (current) {
		const siblings = current[layoutSymbol].children;
		siblings.splice(siblings.indexOf(element), 1);
	}
	if (parent) parent[layoutSymbol].children.push(element);
	element[layoutSymbol].parent = parent;
}

function paintNode(node: BridgeNode, screen: string[], totalWidth: number): void {
	const { rect, clip } = node.element[layoutSymbol];
	if (node.kind === "leaf") {
		const leaf = node.element as LegacyLeafElement;
		paintLines(leaf.lines, leaf.lineOffset, rect, clip, screen, totalWidth);
	}
	for (const child of node.children) paintNode(child, screen, totalWidth);
	if (node.kind === "scroll") {
		const scroll = node.element as LegacyScrollElement;
		const contentHeight = node.children[0]?.element[layoutSymbol].rect.height ?? scroll.contentLines.length;
		paintScrollbar({ scrollView: scroll.state, rect, clip, contentHeight }, screen, totalWidth);
	}
	node.paintFrame?.(rect, clip, screen, totalWidth);
}

/**
 * Projects a tree of legacy components onto the elements of a document and draws it the way TuiAltScreen does: the
 * components render to strings, the strings are composited into screen rows, and the host turns the rows into cells.
 *
 * Each frame reuses the element of every component it saw in the frame before, so scroll positions and the element
 * identities a host hands out survive. A component that appears twice in one tree gets a second, temporary element.
 */
export class LegacyComponentBridge implements LegacyMeasures {
	private readonly requestViewRender: () => void;
	private context: MeasureContext = {
		viewport: { width: 0, height: 0 },
		renderCache: new Map(),
		reusableOutput: undefined,
	};
	private nodes = new Map<Component, BridgeNode>();
	private previousNodes = new Map<Component, BridgeNode>();
	private root: BridgeNode | undefined;
	private attached: Element | undefined;
	private primaryScrollView: LegacyScrollView | undefined;
	private primaryElement: LegacyScrollElement | undefined;

	constructor(host: LegacyBridgeHost) {
		this.requestViewRender = () => host.requestViewRender();
	}

	/** Project `component` into `document` and lay the document out for a `width` x `height` viewport. */
	layout(
		document: TuiDocument,
		component: Component | undefined,
		width: number,
		height: number,
		reusableOutput: LayoutRenderCache | undefined,
	): LegacyFrame {
		this.context = { viewport: { width, height }, renderCache: new Map(), reusableOutput };
		this.previousNodes = this.nodes;
		this.nodes = new Map();
		this.primaryScrollView = undefined;
		this.primaryElement = undefined;
		this.root =
			component === undefined
				? undefined
				: this.project(component, { definite: true, insideScroll: false, measureMode: "stack", style: FILL });
		this.attachRoot(document.root, this.root?.element);
		layoutDocument(document, width, height);
		document.scrollingElement = this.primaryElement ?? null;
		return { renderCache: this.context.renderCache, primaryScrollView: this.primaryScrollView };
	}

	/** Composite the projected tree into `height` rows of `width` columns, as the legacy renderer paints a frame. */
	paint(width: number, height: number): string[] {
		const screen: string[] = Array.from({ length: height }, () => "");
		if (this.root) paintNode(this.root, screen, width);
		return screen;
	}

	/** Drop every element, so that the next frame projects the tree again. */
	reset(): void {
		this.nodes.clear();
		this.previousNodes = new Map();
		this.root = undefined;
	}

	render(component: Component, width: number): readonly string[] {
		return renderCached(this.context, component, width);
	}

	naturalHeight(component: Component, width: number, mode: MeasureMode): number {
		return mode === "stack"
			? measureHeight(this.context, component, width)
			: naturalLayoutHeight(this.context, component, width);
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
		const width = state.getContentWidth(element[layoutSymbol].rect.width);
		element.contentLines = renderCached(this.context, element.content, width);
	}

	private attachRoot(parent: Box, element: Element | undefined): void {
		if (this.attached && this.attached !== element) reparent(this.attached, null);
		if (element) reparent(element, parent);
		this.attached = element;
	}

	private project(component: Component, placement: Placement): BridgeNode {
		const legacy = getLayoutNode(component);
		const node = this.nodeFor(component, legacy);
		const style: BoxStyle = {};
		node.children.length = 0;
		node.element[layoutSymbol].hidden = false;
		switch (node.kind) {
			case "leaf":
				break;
			case "box":
				this.projectBox(node, legacy as BoxLayoutNode, placement, style);
				break;
			case "vstack":
			case "hstack":
				this.projectStack(node, legacy as StackLayoutNode, placement, style);
				break;
			case "scroll":
				this.projectScroll(node, legacy as ScrollLayoutNode, placement);
				break;
		}
		applyStyle(node.element, placement.style, style);
		if (node.element instanceof Box) setChildren(node.element, node.children);
		return node;
	}

	private projectBox(node: BridgeNode, legacy: BoxLayoutNode, placement: Placement, style: BoxStyle): void {
		const element = node.element as LegacyBoxElement;
		const { insets } = legacy;
		style.paddingTop = insets.top;
		style.paddingRight = insets.right;
		style.paddingBottom = insets.bottom;
		style.paddingLeft = insets.left;
		const sizedChild = placement.definite && legacy.children.length === 1;
		element.measureMode = placement.measureMode;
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
					style: sizedChild ? FILL : AUTO,
				}),
			);
		}
	}

	private projectStack(node: BridgeNode, legacy: StackLayoutNode, placement: Placement, style: BoxStyle): void {
		const element = node.element as LegacyBoxElement;
		const row = legacy.type === "hstack";
		style.gap = legacy.gap;
		if (row) {
			style.flexDirection = "row";
			style.alignItems = legacy.align;
		}
		element.measureMode = placement.measureMode;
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
					style: entryStyle(entry, row),
				}),
			);
		}
	}

	private projectScroll(node: BridgeNode, legacy: ScrollLayoutNode, placement: Placement): void {
		const element = node.element as LegacyScrollElement;
		element.measureMode = placement.measureMode;
		element.content = legacy.component;
		node.children.push(
			this.project(legacy.component, {
				definite: false,
				insideScroll: true,
				measureMode: "flow",
				style: AUTO,
			}),
		);
	}

	private nodeFor(component: Component, legacy: LegacyLayoutNode | undefined): BridgeNode {
		const kind: NodeKind = legacy?.type ?? "leaf";
		const duplicate = this.nodes.has(component);
		const previous = duplicate ? undefined : this.previousNodes.get(component);
		const node: BridgeNode =
			previous?.kind === kind
				? previous
				: { kind, element: this.createElement(component, kind, legacy), children: [] };
		if (!duplicate) this.nodes.set(component, node);
		return node;
	}

	private createElement(component: Component, kind: NodeKind, legacy: LegacyLayoutNode | undefined): Element {
		if (kind === "leaf") return new LegacyLeafElement(this, component);
		if (kind === "scroll") return new LegacyScrollElement(this, component, legacy as ScrollLayoutNode);
		return new LegacyBoxElement(this, component);
	}
}
