import assert from "node:assert";
import { after, before, describe, it } from "node:test";
import { indexedColor, rgbColor } from "../src/colors.ts";
import { CellAttr, CellBuffer, cellColor } from "../src/dom/cell-buffer.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { paintDocument, setTerminalColors, TuiDocument } from "../src/dom/document.ts";
import { ScrollView } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { DocumentPointer, hitTest, type PointerInput } from "../src/dom/pointer.ts";
import { Popover } from "../src/dom/popover.ts";
import { Span, TextBlock } from "../src/dom/text.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";

function createDocument(columns: number, rows: number) {
	const document = new TuiDocument({ requestRender: () => {} });
	let buffer = new CellBuffer(columns, rows);
	const render = (): string[] => {
		layoutDocument(document, columns, rows);
		buffer = new CellBuffer(columns, rows);
		paintDocument(document, buffer);
		return Array.from({ length: rows }, (_, y) => buffer.rowText(y).trimEnd());
	};
	return { document, render, buffer: () => buffer, pointer: new DocumentPointer(document) };
}

function input(type: PointerInput["type"], x: number, y: number, extra: Partial<PointerInput> = {}): PointerInput {
	return { type, x, y, button: type === "move" ? "none" : "left", shift: false, alt: false, ctrl: false, ...extra };
}

function dialogWith(...lines: string[]): Dialog {
	const dialog = new Dialog();
	dialog.append(...lines.map((line) => new TextBlock(line)));
	return dialog;
}

describe("Dialog", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("shows centered over the page, as large as its content, until it closes", () => {
		const { document, render } = createDocument(12, 5);
		const dialog = dialogWith("ab", "cd");
		const events: string[] = [];
		dialog.addEventListener("close", (event) => events.push(`${event.type} ${event.target === dialog}`));
		assert.throws(() => dialog.showModal(), /A Dialog has to be in a document to be shown/);
		document.root.append(new TextBlock("page"), dialog);
		assert.deepStrictEqual(render(), ["page", "", "", "", ""]);

		dialog.showModal();
		dialog.showModal();
		assert.strictEqual(dialog.open, true);
		assert.deepStrictEqual(render(), ["page", "     ab", "     cd", "", ""]);
		assert.deepStrictEqual(dialog.getBoundingClientRect(), { x: 5, y: 1, width: 2, height: 2 });

		dialog.close();
		dialog.close();
		assert.deepStrictEqual([dialog.open, events], [false, ["close true"]]);
		assert.deepStrictEqual(render(), ["page", "", "", "", ""]);
	});

	it("keeps two columns at each side of the screen and a row above and below, within its own size limits", () => {
		const { document, render } = createDocument(20, 8);
		const dialog = dialogWith("x");
		Object.assign(dialog.style, { minWidth: 30, height: 20, borderStyle: "rounded" });
		document.root.append(dialog);
		dialog.showModal();
		render();
		assert.deepStrictEqual(dialog.getBoundingClientRect(), { x: 2, y: 1, width: 16, height: 6 });

		dialog.replaceChildren(new TextBlock("x".repeat(12)));
		Object.assign(dialog.style, { minWidth: 6, maxWidth: 8, height: undefined, maxHeight: 2 });
		render();
		assert.deepStrictEqual(dialog.getBoundingClientRect(), { x: 6, y: 3, width: 8, height: 2 });
	});

	it("fades the page under its backdrop toward the terminal's background, once the terminal reported it", () => {
		const { document, render, buffer } = createDocument(8, 3);
		const faint = new Span("f");
		faint.style.dim = true;
		const link = new Span("l");
		link.href = "https://example.com";
		const colored = new Span("c");
		Object.assign(colored.style, { color: rgbColor(200, 100, 0), backgroundColor: indexedColor(4) });
		const page = new TextBlock("d");
		page.append(faint, link, colored);
		document.root.append(page);
		const dialog = dialogWith("ok");
		document.root.append(dialog);
		dialog.showModal();

		render();
		const linked = buffer().links[2];
		assert.deepStrictEqual([buffer().fg[0], buffer().attrs[1], linked !== ""], [0, CellAttr.Dim, true]);

		setTerminalColors(document, {
			background: { r: 0, g: 0, b: 100 },
			foreground: { r: 200, g: 200, b: 200 },
			palette: Array.from({ length: 16 }, () => ({ r: 0, g: 0, b: 250 })),
		});
		assert.deepStrictEqual(render()[0], "dflc");
		const rgb = (r: number, g: number, b: number) => cellColor(rgbColor(r, g, b));
		assert.deepStrictEqual(
			[buffer().fg[0], buffer().bg[0], buffer().fg[1], buffer().attrs[1], buffer().links[2]],
			[rgb(80, 80, 140), 0, rgb(44, 44, 122), 0, ""],
		);
		assert.deepStrictEqual([buffer().fg[3], buffer().bg[3]], [rgb(80, 40, 60), rgb(0, 0, 160)]);
		assert.deepStrictEqual(render()[1], "   ok");
		assert.strictEqual(buffer().fg[8 + 3], 0);

		setTerminalColors(document, { background: { r: 255, g: 255, b: 255 } });
		render();
		assert.strictEqual(buffer().fg[0], rgb(153, 153, 153));
	});

	it("takes the pointer everywhere, and closes on a click on its backdrop when asked to", () => {
		const { document, render, pointer } = createDocument(12, 5);
		const page = new ScrollView();
		Object.assign(page.style, { height: 5 });
		page.append(...Array.from({ length: 9 }, (_, index) => new TextBlock(`row ${index}`)));
		document.scrollingElement = page;
		const dialog = dialogWith("dialog");
		document.root.append(page, dialog);
		dialog.showModal();
		render();
		const events: string[] = [];
		page.addEventListener("pointerdown", () => events.push("page pointerdown"));
		dialog.addEventListener("click", (event) => events.push(`click on ${event.target === dialog ? "dialog" : "text"}`));
		dialog.addEventListener("cancel", (event) => events.push(`cancel ${event.reason}`));

		assert.strictEqual(hitTest(document, 0, 0)?.element, dialog);
		assert.strictEqual(pointer.handle(input("wheel", 0, 0, { button: "none", wheelDelta: 3 }), false), "document");
		assert.strictEqual(page.scrollTop, 0);
		assert.strictEqual(pointer.handle(input("press", 0, 0), false), "selection");
		assert.strictEqual(pointer.handle(input("release", 0, 0), false), "selection");
		assert.deepStrictEqual([dialog.open, events], [true, ["click on dialog"]]);

		dialog.closeOnOutsideClick = true;
		pointer.handle(input("press", 4, 2), false);
		pointer.handle(input("drag", 0, 0), false);
		pointer.handle(input("release", 0, 0), false);
		pointer.handle(input("press", 0, 0), false);
		pointer.handle(input("release", 4, 2), false);
		assert.deepStrictEqual([dialog.open, events.length], [true, 3]);

		dialog.addEventListener("cancel", (event) => event.preventDefault(), { once: true });
		pointer.handle(input("press", 0, 4), false);
		pointer.handle(input("release", 11, 4), false);
		assert.strictEqual(dialog.open, true);
		pointer.handle(input("press", 0, 4), false);
		pointer.handle(input("release", 0, 4), false);
		assert.deepStrictEqual(
			[dialog.open, events],
			[false, [...Array(3).fill("click on dialog"), "cancel outside", "click on dialog", "cancel outside", "click on dialog"]],
		);
		assert.strictEqual(hitTest(document, 0, 0)?.element, page.children[0]);
	});

	it("leaves a press with the main button in it or on its backdrop to the host's text selection until that button's release, unless a pointerdown listener cancelled it", () => {
		const { document, render, pointer } = createDocument(12, 5);
		const page = new ScrollView();
		Object.assign(page.style, { height: 5 });
		page.append(...Array.from({ length: 9 }, (_, index) => new TextBlock(`row ${index}`)));
		document.scrollingElement = page;
		const view = new ScrollView();
		Object.assign(view.style, { height: 2, scrollbarGutter: "stable" });
		view.append(...["one", "two", "three", "four"].map((text) => new TextBlock(text)));
		const dialog = new Dialog();
		dialog.append(view);
		document.root.append(page, dialog);
		dialog.showModal();
		render();
		assert.deepStrictEqual(dialog.getBoundingClientRect(), { x: 3, y: 1, width: 6, height: 2 });

		let clicks = 0;
		dialog.addEventListener("click", () => clicks++);
		assert.strictEqual(pointer.handle(input("press", 3, 1), false), "selection");
		assert.strictEqual(pointer.handle(input("drag", 0, 0), true), "selection");
		assert.strictEqual(pointer.handle(input("press", 0, 0, { button: "right" }), true), "selection");
		assert.strictEqual(pointer.handle(input("release", 0, 0, { button: "right" }), true), "selection");
		assert.strictEqual(clicks, 0);
		assert.strictEqual(pointer.handle(input("wheel", 3, 1, { button: "none", wheelDelta: 1 }), true), "document");
		assert.deepStrictEqual([view.scrollTop, page.scrollTop], [1, 0]);
		assert.strictEqual(pointer.handle(input("release", 0, 0), true), "selection");
		assert.strictEqual(pointer.handle(input("wheel", 3, 1, { button: "none", wheelDelta: 1 }), true), "host");

		assert.strictEqual(pointer.handle(input("press", 3, 1, { button: "right" }), false), "document");
		assert.strictEqual(pointer.handle(input("release", 3, 1, { button: "right" }), false), "document");
		assert.strictEqual(pointer.handle(input("press", 0, 0), false), "selection");
		assert.strictEqual(pointer.handle(input("release", 0, 0), false), "selection");
		dialog.addEventListener("pointerdown", (event) => event.preventDefault(), { once: true });
		assert.strictEqual(pointer.handle(input("press", 3, 1), false), "document");
		assert.strictEqual(pointer.handle(input("release", 3, 1), false), "document");
		assert.strictEqual(pointer.handle(input("press", 3, 1), false), "selection");
	});

	it("leaves the pointer to a popover shown over it, and the popovers under it alone", () => {
		const { document, render, pointer } = createDocument(12, 5);
		const page = new ScrollView();
		Object.assign(page.style, { height: 5 });
		page.append(...Array.from({ length: 9 }, (_, index) => new TextBlock(`row ${index}`)));
		document.scrollingElement = page;
		const below = new Popover();
		below.closeOnOutsideClick = true;
		below.append(new TextBlock("below"));
		const dialog = dialogWith("dialog");
		const above = new Popover();
		Object.assign(above.style, { top: 0, left: 0 });
		above.append(new TextBlock("above"));
		document.root.append(page, below, dialog, above);
		below.show();
		dialog.showModal();
		above.show();
		render();
		assert.strictEqual(hitTest(document, 0, 0)?.element, above.children[0]);
		pointer.handle(input("wheel", 0, 0, { button: "none", wheelDelta: 3 }), false);
		assert.strictEqual(page.scrollTop, 0);
		assert.strictEqual(hitTest(document, 0, 4)?.element, dialog);
		pointer.handle(input("press", 0, 4), false);
		pointer.handle(input("release", 0, 4), false);
		assert.deepStrictEqual([below.open, dialog.open], [true, true]);
	});
});
