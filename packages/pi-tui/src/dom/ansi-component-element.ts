import { cursorLineOffset } from "../layout.ts";
import type { Component } from "../tui.ts";
import { visibleWidth } from "../utils.ts";
import {
	type BaseBoxStyle,
	type Box,
	type CanvasHooks,
	Element,
	ensureExtras,
	type FlexItemStyle,
	hooksSymbol,
	layoutSymbol,
	type StateStyles,
} from "./element.ts";

export const DOM_ELEMENT = Symbol("pi-tui.dom.element");

/**
 * A component that is also an element tree. TuiDomScreen mounts its box where the component sits and lays out and
 * paints the elements; hosts that draw lines of text still call render().
 */
export interface DomComponent extends Component {
	/** Returns the same box for as long as the component shows it. */
	[DOM_ELEMENT](): Box;
}

export function isDomComponent(component: Component): component is DomComponent {
	return DOM_ELEMENT in component;
}

export const renderedSymbol = Symbol("pi-tui.dom.rendered");
export const linesAtSymbol = Symbol("pi-tui.dom.linesAt");

export interface RenderedLines {
	lines: readonly string[];
	lineOffset: number;
}

const NO_LINES: readonly string[] = [];

type AnsiComponentStyle = FlexItemStyle & Pick<BaseBoxStyle, "cursor">;

/**
 * A component that is not an element tree, sized and drawn from the lines its render(width) returns, like a replaced
 * element in a browser. Nothing reports when the component changes, so every frame that may change it renders it
 * again, once, and lays it out again only when its lines take other rows or columns. TuiDomScreen shows it inside the
 * element tree of a DomComponent, with image lines placed as they are for other components.
 */
export class AnsiComponentElement extends Element {
	declare readonly style: AnsiComponentStyle & StateStyles<AnsiComponentStyle>;
	readonly component: Component;
	/** @internal */
	readonly [renderedSymbol]: RenderedLines = { lines: NO_LINES, lineOffset: 0 };
	/** @internal */
	override readonly [hooksSymbol]: CanvasHooks = {
		measureWidth: (width) => widestLine(this[linesAtSymbol](width)),
		measureHeight: (width) => this[linesAtSymbol](width).length,
		beforeLayout: (rect) => {
			const rendered = this[renderedSymbol];
			rendered.lines = rect.width > 0 ? this[linesAtSymbol](rect.width) : NO_LINES;
			rendered.lineOffset = cursorLineOffset(rendered.lines, rect.height);
		},
		beforePoll: () => {
			this.cachedWidth = -1;
		},
		paint: () => {},
	};
	private cachedWidth = -1;
	private cachedLines: readonly string[] = NO_LINES;

	constructor(component: Component) {
		super();
		this.component = component;
		ensureExtras(this[layoutSymbol]).layoutChanges = "polled";
	}

	/**
	 * The lines the component renders at `width`, rendered once until the element is polled or measured at another.
	 * @internal
	 */
	[linesAtSymbol](width: number): readonly string[] {
		if (width !== this.cachedWidth) {
			this.cachedLines = this.component.render(width);
			this.cachedWidth = width;
		}
		return this.cachedLines;
	}
}

function widestLine(lines: readonly string[]): number {
	return lines.reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
}
