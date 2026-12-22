import type { ScrollView } from "./components/scroll-view.ts";
import { AnsiComponentElement, linesAtSymbol } from "./dom/ansi-component-element.ts";
import { spansFromAnsi } from "./dom/ansi-style.ts";
import { type StyleColor, themeColor, withAlpha } from "./dom/color.ts";
import { hostLayersSymbol, type TuiDocument } from "./dom/document.ts";
import { detachGenerated, type Element, ensureExtras, generateFor, layoutSymbol } from "./dom/element.ts";
import { layOutAt } from "./dom/layout.ts";
import { replaceTextWhileLayingOut, TextBlock } from "./dom/text.ts";
import { getScrollbarGeometry, getScrollViewBox, type LayoutFrame } from "./layout.ts";
import { isImageLine } from "./terminal-image.ts";
import { type Component, CURSOR_MARKER, type ScreenPatch } from "./tui.ts";
import type { ScreenFrame } from "./tui-alt-screen.ts";
import { truncateToWidth, visibleWidth } from "./utils.ts";

const HOVERED_BUTTON = withAlpha(themeColor("text"), 0.08);
const PRESSED_BUTTON = withAlpha(themeColor("text"), 0.14);

/**
 * Gives a button a background under the pointer, and a stronger one while the main button is down on it, in a document
 * whose theme has a text color.
 */
export function lightUpUnderPointer(button: TextBlock, document: () => TuiDocument | undefined): void {
	const paint = (background: StyleColor | undefined): void => {
		const themed = document()?.theme?.colors["text"] !== undefined;
		button.style.backgroundColor = themed ? background : undefined;
	};
	button.addEventListener("pointerenter", () => paint(HOVERED_BUTTON));
	button.addEventListener("pointerleave", () => paint(undefined));
	button.addEventListener("pointerdown", (event) => {
		if (event.button === "left") paint(PRESSED_BUTTON);
	});
	button.addEventListener("pointerup", () => paint(HOVERED_BUTTON));
}

/** A scroll view of the layout, and the element that shows it. */
export interface ShownView {
	readonly view: ScrollView;
	readonly element: Element;
}

/** The label at the bottom of a scroll view that is scrolled up; a click on it scrolls the view to its end. */
class JumpLabel extends TextBlock {
	private readonly view: ScrollView;
	private line = "";

	constructor(document: TuiDocument, { view, element }: ShownView) {
		super();
		this.view = view;
		this.style.textWrap = "nowrap";
		lightUpUnderPointer(this, () => document);
		ensureExtras(this[layoutSymbol]).activate = () => view.scrollToEnd();
		// Last, so that making the label does not ask for one more frame.
		generateFor(element, this);
	}

	/** Shows `text` in the middle of the last row of the view, left of its scroll bar. Returns whether it has room. */
	show(text: string, layout: LayoutFrame): boolean {
		const box = getScrollViewBox(layout, this.view);
		if (!box || box.clip.width <= 0 || box.clip.height <= 0) return false;
		const { clip } = box;
		const label = truncateToWidth(text, clip.width, "");
		const x = clip.x + Math.floor((clip.width - visibleWidth(label)) / 2);
		const end = getScrollbarGeometry(box)?.column ?? clip.x + clip.width;
		const line = truncateToWidth(label, Math.max(0, end - x), "");
		const width = visibleWidth(line);
		if (width === 0) return false;
		if (line !== this.line) {
			this.line = line;
			replaceTextWhileLayingOut(this, spansFromAnsi(line));
		}
		layOutAt(this, { x, y: clip.y + clip.height - 1, width, height: 1 });
		return true;
	}
}

const NO_COMPONENT: Component = { render: () => [], invalidate: () => {} };

/** The lines a component rendered for the host, on an overlay or as a flash message. */
class RenderedLines extends AnsiComponentElement {
	private lines: readonly string[] = [];

	constructor(document: TuiDocument) {
		super(NO_COMPONENT);
		generateFor(document.root, this);
		ensureExtras(this[layoutSymbol]).layoutChanges = "volatile";
	}

	override [linesAtSymbol](): readonly string[] {
		return this.lines;
	}

	/**
	 * Shows the lines `rowOffset` rows below their row on the screen. The style a line ends in goes on to its right edge.
	 * The host looks for the cursor in the lines itself, with those of the page.
	 */
	show({ row, col, width, lines }: ScreenPatch, rowOffset: number): void {
		this.lines = lines.map((line) =>
			isImageLine(line)
				? line
				: line.replaceAll(CURSOR_MARKER, "") + " ".repeat(Math.max(0, width - visibleWidth(line))),
		);
		layOutAt(this, { x: col, y: row + rowOffset, width, height: lines.length });
	}
}

/**
 * What TuiDomScreen shows itself with the top layer of its document, as elements it generates: under the top layer the
 * labels that jump to the end of a scroll view, one for each view that follows its end but is scrolled up from it, and
 * over them the overlays; and the flash messages over everything. The pointer goes to what is under a flash message.
 */
export class ScreenLayers {
	private readonly document: TuiDocument;
	private readonly jumpText: (() => string) | undefined;
	private jumpLabels = new Map<Element, JumpLabel>();
	private readonly overlays: RenderedLines[] = [];
	private readonly flashes: RenderedLines[] = [];

	/** `jumpText` gives the text of the labels; without it there are none. */
	constructor(document: TuiDocument, jumpText: (() => string) | undefined) {
		this.document = document;
		this.jumpText = jumpText;
	}

	/** Shows the overlays and flash messages of a frame, and the labels of `views`. */
	show({ layout, overlays, flashes, contentOffset }: ScreenFrame, views: readonly ShownView[]): void {
		this.document[hostLayersSymbol] = {
			labels: this.showJumpLabels(views, layout),
			overlays: this.showLines(this.overlays, overlays, contentOffset),
			messages: this.showLines(this.flashes, flashes, contentOffset),
		};
	}

	/**
	 * A label leaves the document once its view shows none, and is made anew the next time, so it does not keep the look
	 * of its last press.
	 */
	private showJumpLabels(views: readonly ShownView[], layout: LayoutFrame): Element[] {
		const shown = new Map<Element, JumpLabel>();
		for (const shownView of views) {
			const { view, element } = shownView;
			if (!this.jumpText || !view.followEnd || view.isFollowingEnd) continue;
			const label = this.jumpLabels.get(element) ?? new JumpLabel(this.document, shownView);
			if (label.show(this.jumpText(), layout)) shown.set(element, label);
		}
		for (const [element, label] of this.jumpLabels) if (!shown.has(element)) detachGenerated(label);
		this.jumpLabels = shown;
		return [...shown.values()];
	}

	private showLines(elements: RenderedLines[], patches: readonly ScreenPatch[], contentOffset: number): Element[] {
		return patches.map((patch, index) => {
			const element = (elements[index] ??= new RenderedLines(this.document));
			element.show(patch, contentOffset);
			return element;
		});
	}
}
