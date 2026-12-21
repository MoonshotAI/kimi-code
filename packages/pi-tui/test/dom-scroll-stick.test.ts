import assert from "node:assert";
import { describe, it } from "node:test";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { Box, ScrollView } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { DocumentPointer, type PointerInput } from "../src/dom/pointer.ts";
import { Popover } from "../src/dom/popover.ts";
import { TextBlock } from "../src/dom/text.ts";

function createHarness(columns = 20, rows = 8) {
	let currentCols = columns;
	let currentRows = rows;
	const document = new TuiDocument({ requestRender: () => {} });
	const pointer = new DocumentPointer(document);
	const render = (cols = currentCols, r = currentRows): string[] => {
		currentCols = cols;
		currentRows = r;
		layoutDocument(document, cols, r);
		const buffer = new CellBuffer(cols, r);
		paintDocument(document, buffer);
		return Array.from({ length: r }, (_, y) => buffer.rowText(y).trimEnd());
	};
	return { document, pointer, render };
}

function wheel(x: number, y: number, deltaX: number, deltaY: number): PointerInput {
	return {
		type: "wheel",
		x,
		y,
		button: "none",
		shift: false,
		alt: false,
		ctrl: false,
		wheelDeltaX: deltaX,
		wheelDelta: deltaY,
	};
}

function pointerEvent(type: "press" | "drag" | "release", x: number, y: number): PointerInput {
	return { type, x, y, button: "left", shift: false, alt: false, ctrl: false };
}

describe("ScrollView stickToBottom, isAtBottom, scrollToBottom(), and scroll event", () => {
	it("pins to bottom initially and across content or viewport height changes while stickToBottom is true", () => {
		const { document, render } = createHarness(16, 4);
		const view = new ScrollView();
		Object.assign(view.style, { flexGrow: 1, flexBasis: 0, scrollbarWidth: "none" });
		view.stickToBottom = true;
		for (let index = 0; index < 6; index++) {
			view.append(new TextBlock(`line ${index}`));
		}
		document.root.append(view);

		const scrollLog: string[] = [];
		view.addEventListener("scroll", (event) => {
			scrollLog.push(`top=${event.currentTarget.scrollTop}:atBottom=${event.currentTarget.isAtBottom}`);
		});
		let parentSawBubble = false;
		document.root.addEventListener("scroll" as never, () => {
			parentSawBubble = true;
		});

		assert.deepStrictEqual(render(16, 4), ["line 2", "line 3", "line 4", "line 5"]);
		assert.strictEqual(view.scrollTop, 2);
		assert.strictEqual(view.isAtBottom, true);
		assert.strictEqual(parentSawBubble, false);
		assert.deepStrictEqual(scrollLog, ["top=2:atBottom=true"]);

		// Appending streaming lines stays pinned to the bottom.
		view.append(new TextBlock("line 6"), new TextBlock("line 7"));
		assert.deepStrictEqual(render(16, 4), ["line 4", "line 5", "line 6", "line 7"]);
		assert.strictEqual(view.scrollTop, 4);
		assert.strictEqual(view.isAtBottom, true);
		assert.deepStrictEqual(scrollLog, ["top=2:atBottom=true", "top=4:atBottom=true"]);

		// Shrinking viewport height keeps showing the bottom lines.
		assert.deepStrictEqual(render(16, 2), ["line 6", "line 7"]);
		assert.strictEqual(view.scrollTop, 6);
		assert.strictEqual(view.isAtBottom, true);
	});

	it("pauses bottom-following on upward wheel, scrollbar drag, or scrollTop assignment, and resumes at bottom or on scrollToBottom()", () => {
		const { document, pointer, render } = createHarness(16, 4);
		const pop = new Popover();
		Object.assign(pop.style, { top: 0, left: 0, width: 16, height: 4 });
		const view = new ScrollView();
		Object.assign(view.style, { flexGrow: 1, flexBasis: 0 });
		view.stickToBottom = true;
		for (let index = 0; index < 8; index++) {
			view.append(new TextBlock(`row ${index}`));
		}
		pop.append(view);
		document.root.append(pop);
		pop.show();
		render();

		assert.strictEqual(view.scrollTop, 4);
		assert.strictEqual(view.isAtBottom, true);

		// 1. Upward wheel detaches from bottom while keeping stickToBottom === true.
		pointer.handle(wheel(2, 1, 0, -2), false);
		assert.strictEqual(view.stickToBottom, true);
		assert.strictEqual(view.scrollTop, 2);
		assert.strictEqual(view.isAtBottom, false);
		render();

		// Streaming more rows while detached preserves the user's scrollTop = 2.
		view.append(new TextBlock("row 8"), new TextBlock("row 9"));
		assert.deepStrictEqual(render().slice(0, 4), [
			"row 2          │",
			"row 3          ┃",
			"row 4          ┃",
			"row 5          │",
		]);
		assert.strictEqual(view.scrollTop, 2);
		assert.strictEqual(view.isAtBottom, false);

		// 2. Wheeling all the way back to bottom automatically resumes following!
		pointer.handle(wheel(2, 1, 0, 10), false);
		assert.strictEqual(view.scrollTop, 6);
		assert.strictEqual(view.isAtBottom, true);
		render();
		view.append(new TextBlock("row 10"));
		render();
		assert.strictEqual(view.scrollTop, 7);
		assert.strictEqual(view.isAtBottom, true);

		// 3. Dragging scrollbar thumb upward also pauses following; scrollToBottom() resumes it.
		pointer.handle(pointerEvent("press", 15, 3), false);
		pointer.handle(pointerEvent("drag", 15, 0), false);
		pointer.handle(pointerEvent("release", 15, 0), false);
		render();
		assert.strictEqual(view.scrollTop, 0);
		assert.strictEqual(view.isAtBottom, false);
		assert.strictEqual(view.stickToBottom, true);

		view.append(new TextBlock("row 11"));
		render();
		assert.strictEqual(view.scrollTop, 0);

		view.scrollToBottom();
		assert.strictEqual(view.scrollTop, 8);
		assert.strictEqual(view.isAtBottom, true);
		view.append(new TextBlock("row 12"));
		render();
		assert.strictEqual(view.scrollTop, 9);

		// 4. Explicit scrollTop < maxScrollTop pauses following; scrollToBottom() right after dirty content mutation reaches new bottom.
		view.stickToBottom = false;
		view.scrollTop = 3;
		render();
		assert.strictEqual(view.isAtBottom, false);
		view.append(new TextBlock("row 13"), new TextBlock("row 14"));
		view.scrollToBottom();
		render();
		assert.strictEqual(view.scrollTop, 11);
		assert.strictEqual(view.isAtBottom, true);
	});

	it("dispatches non-bubbling scroll event once per actual scrollLeft/scrollTop change without duplicate firing on clamp or diagonal wheel", () => {
		const { document, pointer, render } = createHarness(12, 3);
		const outer = new Box();
		const pop = new Popover();
		Object.assign(pop.style, { top: 0, left: 0, width: 10, height: 3 });
		const view = new ScrollView();
		Object.assign(view.style, { flexGrow: 1, flexBasis: 0, overflowX: "auto", scrollbarWidth: "none" });
		for (let index = 0; index < 6; index++) {
			const line = new TextBlock(`0123456789abcdefgh-${index}`);
			line.style.width = 20;
			view.append(line);
		}
		pop.append(view);
		outer.append(pop);
		document.root.append(outer);
		pop.show();
		render();

		let count = 0;
		view.addEventListener("scroll", () => {
			count++;
		});

		// Diagonal wheel moves both scrollLeft and scrollTop -> exactly 1 scroll event.
		pointer.handle(wheel(2, 1, 4, 2), false);
		assert.strictEqual(count, 1);
		render();
		assert.strictEqual(count, 1);

		// Out-of-range assignment when already at max (scrollTop max is 3) -> 1 event when moving 2 -> 3, 0 extra on layout clamp!
		view.scrollTop = 99;
		assert.strictEqual(count, 2);
		render();
		assert.strictEqual(view.scrollTop, 3);
		assert.strictEqual(count, 2);

		// Setting > max again while already at max (3) emits 0 scroll events.
		view.scrollTop = 99;
		render();
		assert.strictEqual(count, 2);
	});

	it("treats same-value scrollTop/scrollLeft writebacks as pure no-ops without cancelling stickToBottom or scrollToBottom()", () => {
		const { document, render } = createHarness(16, 3);
		const view = new ScrollView();
		Object.assign(view.style, { flexGrow: 1, flexBasis: 0, scrollbarWidth: "none" });
		view.stickToBottom = true;
		for (let index = 0; index < 6; index++) {
			view.append(new TextBlock(`line ${index}`));
		}
		document.root.append(view);
		render();
		assert.strictEqual(view.scrollTop, 3);
		assert.strictEqual(view.isAtBottom, true);

		// Dirtying via append, then writing back current scrollTop must NOT cancel bottom-following.
		view.append(new TextBlock("line 6"));
		view.scrollTop = view.scrollTop;
		view.scrollLeft = view.scrollLeft;
		render();
		assert.strictEqual(view.scrollTop, 4);
		assert.strictEqual(view.isAtBottom, true);

		// Detaching upward, appending, calling scrollToBottom(), then writing back current scrollTop must NOT discard scrollToBottom().
		view.scrollTop = 1;
		render();
		assert.strictEqual(view.isAtBottom, false);
		view.append(new TextBlock("line 7"));
		view.scrollToBottom();
		view.scrollTop = view.scrollTop;
		render();
		assert.strictEqual(view.scrollTop, 5);
		assert.strictEqual(view.isAtBottom, true);
	});

	it("clamps scrollTop and scrollLeft before firing scroll on a clean view so listeners observe painted offsets", () => {
		const { document, render } = createHarness(10, 3);
		const view = new ScrollView();
		Object.assign(view.style, { flexGrow: 1, flexBasis: 0, overflowX: "auto", scrollbarWidth: "none" });
		for (let index = 0; index < 6; index++) {
			const line = new TextBlock(`0123456789abcdef-${index}`);
			line.style.width = 18;
			view.append(line);
		}
		document.root.append(view);
		render();

		const observed: string[] = [];
		view.addEventListener("scroll", (event) => {
			const target = event.currentTarget;
			observed.push(`${target.scrollLeft},${target.scrollTop},${target.isAtBottom}`);
		});

		view.scrollTop = 99;
		assert.strictEqual(view.scrollTop, 3);
		assert.deepStrictEqual(observed, ["0,3,true"]);
		render();
		assert.strictEqual(view.scrollTop, 3);
		assert.deepStrictEqual(observed, ["0,3,true"]);

		view.scrollLeft = 99;
		assert.strictEqual(view.scrollLeft, 8);
		assert.deepStrictEqual(observed, ["0,3,true", "8,3,true"]);
		render();
		assert.strictEqual(view.scrollLeft, 8);
		assert.deepStrictEqual(observed, ["0,3,true", "8,3,true"]);
	});

	it("does not silently re-arm bottom-following when content shrinks up to a detached scrollTop", () => {
		const { document, render } = createHarness(16, 3);
		const view = new ScrollView();
		Object.assign(view.style, { flexGrow: 1, flexBasis: 0, scrollbarWidth: "none" });
		view.stickToBottom = true;
		const rows = Array.from({ length: 8 }, (_, index) => new TextBlock(`row ${index}`));
		view.append(...rows);
		document.root.append(view);
		render();
		assert.strictEqual(view.scrollTop, 5);

		// User scrolls up to detach from bottom.
		view.scrollTop = 2;
		render();
		assert.strictEqual(view.isAtBottom, false);

		// Collapsing content so maxScrollTop becomes 2 (<= current scrollTop 2) clamps without re-arming bottom-following.
		for (let index = 5; index < 8; index++) rows[index]!.remove();
		render();
		assert.strictEqual(view.scrollTop, 2);

		// Appending new lines must stay at scrollTop = 2 rather than auto-tailing again.
		view.append(new TextBlock("tail a"), new TextBlock("tail b"));
		render();
		assert.strictEqual(view.scrollTop, 2);
		assert.strictEqual(view.isAtBottom, false);
	});
});
