import assert from "node:assert";
import { describe, it } from "node:test";
import { parseColor } from "../src/colors.ts";
import { AnsiComponentElement } from "../src/dom/ansi-component-element.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import {
	Box,
	type BoxStyle,
	type Element,
	isActive,
	isHovered,
	layoutSymbol,
	ScrollView,
	setInputModality,
} from "../src/dom/element.ts";
import { Image } from "../src/dom/image.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { DocumentPointer, type PointerInput } from "../src/dom/pointer.ts";
import { Popover } from "../src/dom/popover.ts";
import { Span, TextBlock } from "../src/dom/text.ts";
import { Input, TextArea } from "../src/dom/text-control.ts";

const GRAY = parseColor("#888888");
const RED = parseColor("#ff0000");
const GREEN = parseColor("#00ff00");
const BLUE = parseColor("#0000ff");
const YELLOW = parseColor("#ffff00");
const COLUMNS = 30;
const ROWS = 10;

function createPage() {
	let requests = 0;
	const document = new TuiDocument({
		requestRender: () => {
			requests++;
		},
	});
	const pointer = new DocumentPointer(document);
	const input = (type: PointerInput["type"], x: number, y: number): void => {
		const button = type === "move" ? "none" : "left";
		pointer.handle({ type, x, y, button, shift: false, alt: false, ctrl: false } as PointerInput, false);
	};
	const render = (): CellBuffer => {
		const buffer = new CellBuffer(COLUMNS, ROWS);
		layoutDocument(document, COLUMNS, ROWS);
		paintDocument(document, buffer);
		pointer.afterFrame();
		return buffer;
	};
	return {
		document,
		pointer,
		render,
		move: (x: number, y: number) => input("move", x, y),
		press: (x: number, y: number) => input("press", x, y),
		release: (x: number, y: number) => input("release", x, y),
		takeRequests: () => {
			const count = requests;
			requests = 0;
			return count;
		},
	};
}

function box(style: BoxStyle = {}): Box {
	const element = new Box();
	Object.assign(element.style, style);
	return element;
}

function button(style: BoxStyle = {}): Box {
	const element = box({ height: 1, ...style });
	element.focusable = true;
	return element;
}

/** The style the element is laid out and painted with. */
function used(element: Element): BoxStyle {
	return element[layoutSymbol].style;
}

describe("styles for the states of an element", () => {
	it("applies them in one order, whatever order the object lists them in", () => {
		const { document, render, move, press, release } = createPage();
		const target = button({
			"&:active": { backgroundColor: RED },
			"&:focus-visible": { backgroundColor: GREEN },
			"&:hover": { backgroundColor: BLUE },
			"&:focus-within": { backgroundColor: YELLOW },
			backgroundColor: GRAY,
		});
		const other = button();
		document.root.append(target, other);
		render();
		assert.strictEqual(used(target).backgroundColor, GRAY);

		setInputModality(document.root, "pointer");
		target.focus();
		assert.strictEqual(used(target).backgroundColor, YELLOW);
		move(1, 0);
		assert.strictEqual(used(target).backgroundColor, BLUE);
		target.blur();
		setInputModality(document.root, "keyboard");
		target.focus();
		assert.strictEqual(used(target).backgroundColor, GREEN);
		press(1, 0);
		assert.strictEqual(used(target).backgroundColor, RED);
		release(1, 0);
		assert.strictEqual(used(target).backgroundColor, GREEN);
		other.focus();
		assert.strictEqual(used(target).backgroundColor, BLUE);
		move(1, 1);
		assert.strictEqual(used(target).backgroundColor, GRAY);
	});

	it("combines what the states set, and a shorthand replaces the sides set before it", () => {
		const { document, render, move } = createPage();
		const target = button({
			borderStyle: "solid",
			borderTopStyle: "none",
			borderColor: GRAY,
			borderLeftColor: RED,
			gap: 1,
			rowGap: 3,
			"&:focus-within": { borderBottomColor: YELLOW, paddingLeft: 2 },
			"&:hover": { borderStyle: "rounded", borderColor: BLUE, gap: 2 },
		});
		document.root.append(target);
		render();
		target.focus();
		assert.strictEqual(used(target).borderLeftColor, RED);
		assert.strictEqual(used(target).borderBottomColor, YELLOW);
		assert.strictEqual(used(target).paddingLeft, 2);

		move(1, 0);
		assert.strictEqual(used(target).borderStyle, "rounded");
		assert.strictEqual(used(target).borderTopStyle, undefined);
		assert.strictEqual(used(target).borderColor, BLUE);
		assert.strictEqual(used(target).borderLeftColor, undefined);
		assert.strictEqual(used(target).borderBottomColor, undefined);
		assert.strictEqual(used(target).rowGap, undefined);
		assert.strictEqual(used(target).paddingLeft, 2);

		move(29, 9);
		assert.strictEqual(used(target).borderTopStyle, "none");
		assert.strictEqual(used(target).borderLeftColor, RED);
		assert.strictEqual(used(target).rowGap, 3);
	});

	it("leaves the style that was set as it is", () => {
		const { document, render, move } = createPage();
		const target = button({ borderColor: GRAY, borderLeftColor: RED, "&:hover": { borderColor: BLUE } });
		document.root.append(target);
		render();
		move(1, 0);
		assert.strictEqual(target.style.borderColor, GRAY);
		assert.strictEqual(target.style.borderLeftColor, RED);
		assert.deepStrictEqual({ ...target.style["&:hover"] }, { borderColor: BLUE });
	});

	it("follows changes to the styles of a state, and to the others, while the element is in it", () => {
		const { document, render, move } = createPage();
		const target = button({ borderColor: GRAY, "&:hover": { borderColor: BLUE } });
		document.root.append(target);
		render();
		move(1, 0);

		target.style["&:hover"]!.backgroundColor = RED;
		assert.strictEqual(used(target).backgroundColor, RED);
		target.style.backgroundColor = GREEN;
		assert.strictEqual(used(target).backgroundColor, RED);
		delete target.style["&:hover"]!.backgroundColor;
		assert.strictEqual(used(target).backgroundColor, GREEN);

		target.style["&:hover"] = { paddingLeft: 1 };
		assert.strictEqual(used(target).paddingLeft, 1);
		target.style["&:active"] = { paddingLeft: 5 };
		assert.strictEqual(used(target).paddingLeft, 1);
		delete target.style["&:hover"];
		assert.strictEqual(used(target).paddingLeft, undefined);
		target.style["&:hover"] = { paddingLeft: 3 };
		target.style["&:hover"] = undefined;
		assert.strictEqual(used(target).paddingLeft, undefined);
		assert.strictEqual(used(target).backgroundColor, GREEN);
	});

	it("copies the object that is assigned", () => {
		const { document, render, move } = createPage();
		const shared: BoxStyle["&:hover"] = { backgroundColor: BLUE };
		const first = button({ "&:hover": shared });
		const second = button({ "&:hover": shared });
		document.root.append(first, second);
		render();
		first.style["&:hover"]!.backgroundColor = RED;
		assert.strictEqual(shared.backgroundColor, BLUE);
		move(1, 1);
		assert.strictEqual(used(second).backgroundColor, BLUE);
	});

	it("does not count undefined as a value of a state", () => {
		const { document, render, move } = createPage();
		const target = button({ backgroundColor: GRAY, "&:hover": { backgroundColor: undefined } });
		document.root.append(target);
		render();
		move(1, 0);
		assert.strictEqual(used(target).backgroundColor, GRAY);
	});

	it("works the style of an element out only while it has styles for a state", () => {
		const target = button({ backgroundColor: GRAY });
		const own = used(target);
		target.style.paddingLeft = 1;
		assert.strictEqual(used(target), own);
		assert.strictEqual(target[layoutSymbol].extras?.ownStyle, undefined);

		target.style["&:hover"] = { paddingLeft: 2 };
		assert.notStrictEqual(used(target), own);
		delete target.style["&:hover"];
		assert.strictEqual(used(target), own);
		assert.deepStrictEqual({ ...own }, { height: 1, backgroundColor: GRAY, paddingLeft: 1 });
	});

	it("repaints for a color and lays out for a size, and does neither for a state without styles", () => {
		const { document, render, move, takeRequests } = createPage();
		const plain = button();
		const colored = button({ "&:hover": { backgroundColor: BLUE } });
		const sized = button({ "&:hover": { height: 3 } });
		const last = button();
		document.root.append(plain, colored, sized, last);
		render();
		const dirty = (element: Element): boolean => element[layoutSymbol].dirty;

		takeRequests();
		move(1, 0);
		assert.strictEqual(takeRequests(), 0);
		move(1, 1);
		assert.ok(takeRequests() > 0);
		assert.strictEqual(dirty(colored), false);
		move(1, 2);
		assert.ok(takeRequests() > 0);
		assert.strictEqual(dirty(sized), true);
		render();
		assert.strictEqual(sized.getBoundingClientRect().height, 3);
		assert.strictEqual(last.getBoundingClientRect().y, 5);
	});

	it("paints the text of a TextBlock and a Span with the styles of their states", () => {
		const { document, render, move } = createPage();
		const block = new TextBlock("one ");
		const link = new Span("two");
		Object.assign(block.style, { "&:hover": { bold: true } });
		Object.assign(link.style, { "&:hover": { underline: true } });
		block.append(link);
		document.root.append(block);
		const painted = (): number[] => {
			const { attrs } = render();
			return [attrs[0]!, attrs[4]!];
		};
		assert.deepStrictEqual(painted(), [0, 0]);

		move(0, 0);
		assert.deepStrictEqual([isHovered(block), isHovered(link)], [true, false]);
		const [bold, inherited] = painted();
		assert.notStrictEqual(bold, 0);
		assert.strictEqual(inherited, bold);
		move(5, 0);
		assert.deepStrictEqual([isHovered(block), isHovered(link)], [true, true]);
		const [outside, inside] = painted();
		assert.strictEqual(outside, bold);
		assert.notStrictEqual(inside, bold);
		move(20, 5);
		assert.deepStrictEqual(painted(), [0, 0]);
	});

	it("covers the styles of a ScrollView, a Dialog and a Popover", () => {
		const { document, render, move } = createPage();
		const view = new ScrollView();
		Object.assign(view.style, { height: 2, "&:hover": { scrollbarGutter: "stable" } });
		view.append(new TextBlock("text"));
		const dialog = new Dialog();
		dialog.style["&:focus-within"] = { borderColor: BLUE };
		const popover = new Popover();
		popover.style["&:hover"] = { borderColor: RED };
		document.root.append(view, dialog, popover);
		render();
		assert.strictEqual(view.clientWidth, COLUMNS);
		move(1, 0);
		render();
		assert.strictEqual(view.clientWidth, COLUMNS - 1);
		dialog.showModal();
		assert.strictEqual(used(dialog).borderColor, BLUE);
		dialog.close();
		assert.strictEqual(used(dialog).borderColor, undefined);
	});

	// A type checker decides whether these states take the same styles as the elements do; running it shows they apply.
	it("covers the styles of a text control, an Image and an AnsiComponentElement", () => {
		const { document, render, move } = createPage();
		const field = new Input();
		field.placeholder = "name";
		field.style["&:hover"] = { bold: true, placeholderColor: BLUE, ghostTextColor: GREEN, overscrollBehavior: "contain" };
		const area = new TextArea();
		area.placeholder = "text";
		area.style["&:hover"] = { color: RED, placeholderColor: BLUE };
		const image = new Image();
		image.alt = "picture";
		image.style["&:hover"] = { color: RED, cursor: "pointer", bold: true };
		const lines = new AnsiComponentElement({ render: () => ["lines"], invalidate: () => {} });
		lines.style["&:hover"] = { cursor: "pointer", width: 3 };
		const elements = [field, area, image, lines];
		document.root.append(...elements);
		render();
		const shown = elements.map((element) => {
			const { x, y } = element.getBoundingClientRect();
			move(x, y);
			render();
			return used(element);
		});
		assert.deepStrictEqual(
			shown.map((style) => ({ ...style })),
			elements.map((element) => ({ ...element.style["&:hover"] })),
		);
		assert.deepStrictEqual(used(field), {});
	});
});

describe("&:focus-within", () => {
	it("applies to the element that has the focus and to those around it", () => {
		const { document } = createPage();
		const style: BoxStyle = { "&:focus-within": { borderColor: BLUE } };
		const outer = box(style);
		const left = box(style);
		const right = box(style);
		const first = button(style);
		const second = button(style);
		left.append(first);
		right.append(second);
		outer.append(left, right);
		document.root.append(outer);
		const within = () => [outer, left, first, right, second].map((element) => used(element).borderColor === BLUE);

		assert.deepStrictEqual(within(), [false, false, false, false, false]);
		first.focus();
		assert.deepStrictEqual(within(), [true, true, true, false, false]);
		second.focus();
		assert.deepStrictEqual(within(), [true, false, false, true, true]);
		right.remove();
		assert.deepStrictEqual(within(), [false, false, false, false, false]);
	});

	it("applies to an element around an open Dialog or Popover that has the focus", () => {
		for (const Layer of [Dialog, Popover]) {
			const { document, render } = createPage();
			const owner = box({ "&:focus-within": { borderColor: BLUE } });
			const layer = new Layer();
			const field = button();
			layer.append(field);
			owner.append(layer);
			document.root.append(owner);
			render();
			if (layer instanceof Dialog) layer.showModal();
			else layer.show();
			field.focus();
			assert.strictEqual(used(owner).borderColor, BLUE);
			layer.close();
			assert.strictEqual(used(owner).borderColor, undefined);
		}
	});

	it("applies before the listeners of the focus events run", () => {
		const { document } = createPage();
		const target = button({ "&:focus-within": { borderColor: BLUE }, "&:focus-visible": { paddingLeft: 1 } });
		document.root.append(target);
		const seen: unknown[] = [];
		const look = (): void => void seen.push([used(target).borderColor, used(target).paddingLeft]);
		target.addEventListener("focus", look);
		target.addEventListener("blur", look);
		target.focus();
		target.blur();
		assert.deepStrictEqual(seen, [
			[BLUE, 1],
			[undefined, undefined],
		]);
	});
});

describe("&:hover and &:active", () => {
	it("apply to the element under the pointer and those around it, and only for the main button", () => {
		const { document, pointer, render, move, press, release } = createPage();
		const inner = box({ height: 1 });
		const outer = box();
		const other = box({ height: 1 });
		outer.append(inner);
		document.root.append(outer, other);
		render();

		press(1, 0);
		assert.deepStrictEqual([inner, outer, document.root, other].map(isActive), [true, true, true, false]);
		move(1, 1);
		assert.strictEqual(isActive(inner), true);
		release(1, 1);
		assert.deepStrictEqual([inner, outer, document.root].map(isActive), [false, false, false]);

		const rightButton = { x: 1, y: 0, button: "right", shift: false, alt: false, ctrl: false } as const;
		pointer.handle({ type: "press", ...rightButton }, false);
		assert.strictEqual(isActive(inner), false);
		pointer.handle({ type: "release", ...rightButton }, false);
	});

	it("end when the pointer leaves the terminal", () => {
		const { document, pointer, render, press } = createPage();
		const target = box({ height: 1 });
		document.root.append(target);
		render();
		press(1, 0);
		assert.deepStrictEqual([isHovered(target), isActive(target)], [true, true]);
		pointer.leave();
		assert.deepStrictEqual([isHovered(target), isActive(target)], [false, false]);
	});

	it("end as soon as the element leaves the document, and do not come back when it is put in again", () => {
		for (const leave of [
			(element: Box) => element.remove(),
			(element: Box) => (element.parentElement as Box).replaceChildren(),
			(element: Box) => element.replaceWith(new Box()),
			(element: Box) => element.parentElement!.remove(),
		]) {
			const { document, render, press, release } = createPage();
			const inner = box({ height: 1, "&:hover": { backgroundColor: BLUE }, "&:active": { paddingLeft: 1 } });
			const outer = box();
			const holder = box();
			outer.append(inner);
			holder.append(outer);
			document.root.append(holder);
			render();
			press(1, 0);
			assert.strictEqual(used(inner).backgroundColor, BLUE);
			assert.strictEqual(used(inner).paddingLeft, 1);

			leave(outer);
			assert.deepStrictEqual([isHovered(inner), isActive(inner)], [false, false]);
			assert.strictEqual(used(inner).backgroundColor, undefined);
			assert.strictEqual(used(inner).paddingLeft, undefined);

			document.root.replaceChildren(box({ height: 3 }), outer);
			render();
			assert.deepStrictEqual([isHovered(inner), isActive(inner)], [false, false]);
			release(1, 0);
			assert.strictEqual(isActive(inner), false);
		}
	});

	it("follow what a frame puts under a pointer that does not move", () => {
		const { document, render, move } = createPage();
		const first = box({ height: 1 });
		const second = box({ height: 1 });
		document.root.append(first, second);
		render();
		move(1, 0);
		first.hidden = true;
		render();
		assert.deepStrictEqual([isHovered(first), isHovered(second)], [false, true]);
	});
});

describe("&:focus-visible", () => {
	const ring: BoxStyle = { "&:focus-visible": { borderColor: BLUE } };

	it("applies when a key, or code after a key, moved the focus, and after a press once a key is pressed", () => {
		const { document, render, press, release } = createPage();
		const first = button(ring);
		const second = button(ring);
		document.root.append(first, second);
		render();
		first.focus();
		assert.strictEqual(used(first).borderColor, BLUE);

		press(1, 1);
		release(1, 1);
		assert.strictEqual(document.activeElement, second);
		assert.strictEqual(used(second).borderColor, undefined);
		assert.strictEqual(used(first).borderColor, undefined);

		setInputModality(document.root, "keyboard");
		assert.strictEqual(used(second).borderColor, BLUE);
		first.focus();
		assert.strictEqual(used(first).borderColor, BLUE);
	});

	it("applies to the focused element and not to those around it", () => {
		const { document } = createPage();
		const outer = button(ring);
		const inner = button(ring);
		outer.append(inner);
		document.root.append(outer);
		inner.focus();
		assert.deepStrictEqual([used(inner).borderColor, used(outer).borderColor], [BLUE, undefined]);
	});

	it("always applies to a text control that has the focus", () => {
		const { document, render, press } = createPage();
		const field = new Input();
		Object.assign(field.style, { height: 1, "&:focus-visible": { backgroundColor: BLUE } });
		document.root.append(field);
		render();
		press(1, 0);
		assert.strictEqual(document.activeElement, field);
		assert.strictEqual(used(field).backgroundColor, BLUE);
		field.blur();
		assert.strictEqual(used(field).backgroundColor, undefined);
	});
});

describe("a value that a style does not take", () => {
	/** Values that the types keep out, but that reach a style through `any`, or NaN out of a calculation. */
	const INVALID = {
		color: "#ffffff",
		backgroundColor: 5,
		borderColor: "red",
		placeholderColor: null,
		height: Number.NaN,
		minHeight: Number.NaN,
		maxHeight: Number.NaN,
		paddingTop: Number.NaN,
		gap: Number.NaN,
		lineClamp: Number.NaN,
	};
	const valid = {
		color: RED,
		backgroundColor: GRAY,
		borderTopColor: BLUE,
		placeholderColor: GREEN,
		height: 2,
		minHeight: 1,
		maxHeight: 4,
		paddingTop: 1,
		rowGap: 1,
		lineClamp: 3,
	};

	const SIZES = [
		"width",
		"height",
		"minWidth",
		"minHeight",
		"maxWidth",
		"maxHeight",
		"flexBasis",
		"paddingTop",
		"paddingRight",
		"paddingBottom",
		"paddingLeft",
		"gap",
		"rowGap",
		"columnGap",
	] as const;

	it("is a negative size, but not a negative position or opacity, as in Chrome 159", () => {
		for (const [keys, taken] of [
			[SIZES, false],
			[["top", "right", "bottom", "left", "opacity"] as const, true],
		] as const) {
			for (const key of keys) {
				const { document, render, move } = createPage();
				const target = box({ [key]: 2 });
				const hovered = box({ "&:hover": { [key]: 2 } });
				target.append(new TextBlock("text"));
				hovered.append(target);
				document.root.append(hovered);
				render();
				move(0, 0);
				for (const value of [-5, Number.NEGATIVE_INFINITY]) {
					Object.assign(target.style, { [key]: value });
					Object.assign(hovered.style["&:hover"]!, { [key]: value });
					const expected = { [key]: taken ? value : 2 };
					assert.deepStrictEqual([{ ...used(target) }, { ...used(hovered) }], [expected, expected]);
				}
			}
		}
	});

	it("leaves the style as it was, also in the styles of a state", () => {
		for (const states of [{}, { "&:hover": { ...valid } }]) {
			const { document, render, move, takeRequests } = createPage();
			const target = box({ ...valid, ...states });
			document.root.append(target);
			render();
			move(0, 0);
			render();
			takeRequests();
			Object.assign(target.style, INVALID);
			if (target.style["&:hover"]) Object.assign(target.style["&:hover"], INVALID);
			assert.strictEqual(takeRequests(), 0);
			assert.deepStrictEqual({ ...used(target) }, valid);
		}
	});

	it("is left out of the styles assigned for a state", () => {
		const { document, render, move } = createPage();
		const target = box({ ...valid, "&:hover": { ...(INVALID as object), paddingLeft: 3 } });
		document.root.append(target);
		render();
		move(0, 0);
		assert.deepStrictEqual({ ...used(target) }, { ...valid, paddingLeft: 3 });
	});

	it("does not take the rest of the page away", () => {
		for (const invalid of [INVALID, ...SIZES.map((size) => ({ [size]: -5 }))]) {
			const { document, render } = createPage();
			const target = box();
			const text = new TextBlock("middle");
			target.append(text);
			document.root.append(new TextBlock("before"), target, new TextBlock("after"));
			for (const { style } of [document.root, target, text]) Object.assign(style, invalid);
			const buffer = render();
			assert.deepStrictEqual(
				[0, 1, 2].map((row) => buffer.rowText(row).trim()),
				["before", "middle", "after"],
				Object.keys(invalid).join(),
			);
		}
	});

	it("is not undefined, which unsets the style", () => {
		const target = box({ ...valid });
		Object.assign(target.style, { color: undefined, height: undefined });
		assert.deepStrictEqual([used(target).height, (used(target) as { color?: unknown }).color], [undefined, undefined]);
	});
});
