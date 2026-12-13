import { cursorLineOffset } from "../layout.ts";
import type { Component } from "../tui.ts";
import { visibleWidth } from "../utils.ts";
import { type Box, type CanvasHooks, Element, hooksSymbol, layoutSymbol, type Rect } from "./element.ts";

export const DOM_ELEMENT = Symbol("pi-tui.dom.element");

/**
 * A component that is also an element tree. TuiDomScreen mounts its box where the component sits and lays out and
 * paints the elements; hosts that draw lines of text still call render(). TuiDomScreen reads render(width) too when it
 * searches, copies or jumps between prompts, so it should return the rows the box paints at that width.
 */
export interface DomComponent extends Component {
	/** Returns the same box for as long as the component shows it. */
	[DOM_ELEMENT](): Box;
}

export function isDomComponent(component: Component): component is DomComponent {
	return DOM_ELEMENT in component;
}

type RenderComponent = (component: Component, width: number) => readonly string[];

let renderComponent: RenderComponent = (component, width) => component.render(width);

export function withComponentRenderer(render: RenderComponent, layout: () => void): void {
	const outer = renderComponent;
	renderComponent = render;
	try {
		layout();
	} finally {
		renderComponent = outer;
	}
}

export const renderedSymbol = Symbol("pi-tui.dom.rendered");

export interface RenderedLines {
	lines: readonly string[];
	lineOffset: number;
}

const NO_LINES: readonly string[] = [];

/**
 * A component that is not an element tree, sized and drawn from the lines its render(width) returns, like a replaced
 * element in a browser. Nothing reports when the component changes, so it is measured and laid out on every frame.
 * TuiDomScreen shows it inside the element tree of a DomComponent, with image lines placed as they are for other
 * components.
 */
export class AnsiComponentElement extends Element {
	readonly component: Component;
	readonly [renderedSymbol]: RenderedLines = { lines: NO_LINES, lineOffset: 0 };
	readonly [hooksSymbol]: CanvasHooks = {
		measureWidth: (width) => widestLine(renderComponent(this.component, width)),
		measureHeight: (width) => renderComponent(this.component, width).length,
		beforeLayout: (rect) => renderInto(this[renderedSymbol], this.component, rect),
		paint: () => {},
	};

	constructor(component: Component) {
		super();
		this.component = component;
		this[layoutSymbol].volatile = true;
	}
}

function widestLine(lines: readonly string[]): number {
	return lines.reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
}

function renderInto(rendered: RenderedLines, component: Component, rect: Rect): void {
	rendered.lines = rect.width > 0 ? renderComponent(component, rect.width) : NO_LINES;
	rendered.lineOffset = cursorLineOffset(rendered.lines, rect.height);
}
