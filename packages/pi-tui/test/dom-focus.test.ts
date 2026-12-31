import assert from "node:assert";
import { describe, it } from "node:test";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { Box, type Element, ScrollView, topLayerOf } from "../src/dom/element.ts";
import { TuiKeyboardEvent, TuiPasteEvent } from "../src/dom/events.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { DocumentPointer, type PointerInput } from "../src/dom/pointer.ts";
import { Popover } from "../src/dom/popover.ts";
import { Span, TextBlock } from "../src/dom/text.ts";

function createHarness(columns = 30, rows = 10) {
	let legacyFocus: string | null = null;
	const document = new TuiDocument({
		requestRender: () => {},
		onDomFocusChange: (active) => {
			if (active !== null) legacyFocus = null;
		},
		captureLegacyFocus: () => {
			const saved = legacyFocus;
			return saved === null
				? undefined
				: () => {
						legacyFocus = saved;
					};
		},
	});
	const render = (): void => {
		layoutDocument(document, columns, rows);
		paintDocument(document, new CellBuffer(columns, rows));
	};
	return {
		document,
		pointer: new DocumentPointer(document),
		render,
		getLegacyFocus: () => legacyFocus,
		setLegacyFocus: (id: string | null) => {
			legacyFocus = id;
		},
	};
}

function focusableBox(): Box {
	const box = new Box();
	box.focusable = true;
	return box;
}

function press(x: number, y: number): PointerInput {
	return { type: "press", x, y, button: "left", shift: false, alt: false, ctrl: false };
}

function release(x: number, y: number): PointerInput {
	return { type: "release", x, y, button: "left", shift: false, alt: false, ctrl: false };
}

describe("DOM focus and events", () => {
	it("tracks activeElement and dispatches blur, focusout, focus, and focusin with relatedTarget", () => {
		const { document } = createHarness();
		const group = new Box();
		const first = focusableBox();
		const second = focusableBox();
		group.append(first, second);
		document.root.append(group);

		const log: string[] = [];
		for (const type of ["focus", "blur", "focusin", "focusout"] as const) {
			group.addEventListener(type, (event) => {
				event.preventDefault();
				assert.strictEqual(event.defaultPrevented, false);
				const targetName = event.target === first ? "first" : "second";
				const relatedName =
					event.relatedTarget === first ? "first" : event.relatedTarget === second ? "second" : "null";
				log.push(`group:${type}:${targetName}->${relatedName}`);
			});
		}
		first.addEventListener("focus", (event) => {
			log.push(`first:focus:active=${document.activeElement === first}:related=${event.relatedTarget === null}`);
		});
		first.addEventListener("blur", (event) => {
			log.push(`first:blur:active=${document.activeElement === second}:related=${event.relatedTarget === second}`);
		});

		assert.strictEqual(document.activeElement, null);
		assert.strictEqual(first.isFocused, false);

		first.focus();
		assert.strictEqual(document.activeElement, first);
		assert.strictEqual(first.isFocused, true);
		assert.deepStrictEqual(log.splice(0), [
			"first:focus:active=true:related=true",
			"group:focusin:first->null",
		]);

		second.focus();
		assert.strictEqual(document.activeElement, second);
		assert.strictEqual(first.isFocused, false);
		assert.strictEqual(second.isFocused, true);
		assert.deepStrictEqual(log.splice(0), [
			"first:blur:active=true:related=true",
			"group:focusout:first->second",
			"group:focusin:second->first",
		]);

		second.blur();
		assert.strictEqual(document.activeElement, null);
		assert.deepStrictEqual(log.splice(0), ["group:focusout:second->null"]);
	});

	it("tells whether the focus is in an element or anywhere inside it, a Dialog or Popover child included", () => {
		const { document, render } = createHarness();
		const outer = new Box();
		const inner = new Box();
		const field = focusableBox();
		const sibling = focusableBox();
		inner.append(field);
		outer.append(inner, sibling);
		document.root.append(outer);
		const within = () => [document.root, outer, inner, field, sibling].map((element) => element.hasFocusWithin);

		assert.deepStrictEqual(within(), [false, false, false, false, false]);
		field.focus();
		assert.deepStrictEqual(within(), [true, true, true, true, false]);
		sibling.focus();
		assert.deepStrictEqual(within(), [true, true, false, false, true]);
		sibling.blur();
		assert.deepStrictEqual(within(), [false, false, false, false, false]);

		for (const layer of [new Dialog(), new Popover()]) {
			const button = focusableBox();
			layer.append(button);
			inner.append(layer);
			if (layer instanceof Dialog) layer.showModal();
			else layer.show();
			render();
			button.focus();
			assert.strictEqual(document.activeElement, button);
			assert.strictEqual(layer.hasFocusWithin, true);
			assert.deepStrictEqual(within(), [true, true, true, false, false]);
			layer.remove();
			assert.strictEqual(layer.hasFocusWithin, false);
			assert.deepStrictEqual(within(), [false, false, false, false, false]);
		}
	});

	it("clears activeElement when detached, replaced, hidden, or made non-focusable", () => {
		const { document } = createHarness();
		const wrapper = new Box();
		const nested = focusableBox();
		const toggled = focusableBox();
		const removed = focusableBox();
		wrapper.append(nested);
		document.root.append(wrapper, toggled, removed);

		nested.focus();
		assert.strictEqual(document.activeElement, nested);
		wrapper.hidden = true;
		assert.strictEqual(document.activeElement, null);
		wrapper.hidden = false;
		nested.focus();
		assert.strictEqual(document.activeElement, nested);

		wrapper.replaceChildren();
		assert.strictEqual(document.activeElement, null);

		toggled.focus();
		assert.strictEqual(document.activeElement, toggled);
		toggled.focusable = false;
		assert.strictEqual(document.activeElement, null);

		removed.focus();
		assert.strictEqual(document.activeElement, removed);
		removed.remove();
		assert.strictEqual(document.activeElement, null);
	});

	it("hides an element before it takes the focus from it, so that a blur listener cannot focus a part of it", () => {
		const { document } = createHarness();
		const form = new Box();
		const field = focusableBox();
		const sibling = focusableBox();
		const outside = focusableBox();
		form.append(field, sibling);
		document.root.append(form, outside);

		for (const [next, active] of [
			[sibling, null],
			[outside, outside],
		] as const) {
			form.hidden = false;
			field.focus();
			let hiddenAtBlur: boolean | undefined;
			field.addEventListener(
				"blur",
				() => {
					hiddenAtBlur = form.hidden;
					next.focus();
				},
				{ once: true },
			);
			form.hidden = true;
			assert.strictEqual(hiddenAtBlur, true);
			assert.strictEqual(document.activeElement, active);
		}
	});

	it("takes the focus from a Span that is hidden", () => {
		const { document } = createHarness();
		const block = new TextBlock();
		const link = new Span("link");
		link.focusable = true;
		block.append("a ", link);
		document.root.append(block);
		link.focus();
		assert.strictEqual(document.activeElement, link);
		link.hidden = true;
		assert.strictEqual(document.activeElement, null);
	});

	it("prevents focusing detached, hidden, closed-top-layer, or modal-inert elements", () => {
		const { document } = createHarness();
		const detached = focusableBox();
		detached.focus();
		assert.strictEqual(detached.isFocused, false);

		const pageControl = focusableBox();
		const underPopover = new Popover();
		const underInput = focusableBox();
		underPopover.append(underInput);
		const dialog = new Dialog();
		const dialogInput = focusableBox();
		dialog.append(dialogInput);
		const overPopover = new Popover();
		const overInput = focusableBox();
		overPopover.append(overInput);

		document.root.append(pageControl, underPopover, dialog, overPopover);

		dialogInput.focus();
		assert.strictEqual(document.activeElement, null);

		pageControl.focus();
		assert.strictEqual(document.activeElement, pageControl);

		underPopover.show();
		underInput.focus();
		assert.strictEqual(document.activeElement, underInput);

		dialog.showModal();
		assert.strictEqual(document.activeElement, dialogInput);

		pageControl.focus();
		assert.strictEqual(document.activeElement, dialogInput);
		underInput.focus();
		assert.strictEqual(document.activeElement, dialogInput);

		overPopover.show();
		overInput.focus();
		assert.strictEqual(document.activeElement, overInput);

		overPopover.close();
		assert.strictEqual(document.activeElement, dialogInput);
		dialog.close();
		assert.strictEqual(document.activeElement, underInput);
	});

	it("transfers and restores focus across Dialog and Popover lifecycles, including host legacy focus", () => {
		const { document, getLegacyFocus, setLegacyFocus } = createHarness();
		setLegacyFocus("editor");

		const plainDialog = new Dialog();
		plainDialog.append(new TextBlock("status"));
		document.root.append(plainDialog);

		plainDialog.showModal();
		assert.strictEqual(document.activeElement, plainDialog);
		assert.strictEqual(getLegacyFocus(), null);

		const stackedDialog = new Dialog();
		const firstField = focusableBox();
		const autoField = focusableBox();
		autoField.autoFocus = true;
		stackedDialog.append(firstField, autoField);
		document.root.append(stackedDialog);

		stackedDialog.showModal();
		assert.strictEqual(document.activeElement, autoField);

		const passivePopover = new Popover();
		passivePopover.append(focusableBox());
		document.root.append(passivePopover);
		passivePopover.show();
		assert.strictEqual(document.activeElement, autoField);
		passivePopover.close();
		assert.strictEqual(document.activeElement, autoField);

		plainDialog.close();
		assert.strictEqual(document.activeElement, autoField);

		stackedDialog.close();
		assert.strictEqual(document.activeElement, null);
		assert.strictEqual(getLegacyFocus(), "editor");
	});

	it("gives the focus back when a Dialog or a Popover closes while another one inside it has the focus", () => {
		for (const [Outer, Layer] of [
			[Dialog, Popover],
			[Dialog, Dialog],
			[Popover, Popover],
			[Popover, Dialog],
		] as const) {
			const { document, getLegacyFocus, setLegacyFocus } = createHarness();
			const opener = focusableBox();
			document.root.append(opener);
			for (const from of ["editor", opener]) {
				if (from instanceof Box) from.focus();
				else setLegacyFocus(from);
				const outer = new Outer();
				const layer = new Layer();
				const field = focusableBox();
				field.autoFocus = true;
				layer.append(field);
				outer.append(focusableBox(), layer);
				document.root.append(outer);
				for (const opened of [outer, layer]) {
					if (opened instanceof Popover) opened.show();
					else opened.showModal();
				}
				assert.strictEqual(document.activeElement, field);
				outer.close();
				assert.strictEqual(document.activeElement, from instanceof Box ? from : null);
				assert.strictEqual(getLegacyFocus(), from instanceof Box ? null : from);
				outer.remove();
			}
		}
	});

	it("puts the focus in the same place when open Dialogs and Popovers leave the document as when they close first", () => {
		const leave = (seed: number, closeFirst: boolean) => {
			let state = seed;
			const random = (below: number): number => {
				state = (state * 1103515245 + 12345) & 0x7fffffff;
				return (state >> 8) % below;
			};
			const { document, getLegacyFocus, setLegacyFocus } = createHarness();
			const names = new Map<Element, string>();
			const steps: string[] = [];
			const addField = (parent: Box): Box => {
				const field = focusableBox();
				names.set(field, `field ${names.size}`);
				parent.append(field);
				return field;
			};
			const fields = [addField(document.root), addField(document.root)];
			const holders: Box[] = [new Box(), new Box()];
			document.root.append(...holders);
			if (random(3) === 0) setLegacyFocus("editor");
			else fields[random(2)]!.focus();

			for (let count = 1 + random(4); count > 0; count--) {
				const layer = random(2) ? new Dialog() : new Popover();
				names.set(layer, `${layer.constructor.name} ${names.size}`);
				const parent = holders[random(holders.length)]!;
				parent.append(layer);
				holders.push(layer);
				if (random(5) > 0) {
					fields.push(addField(layer), addField(layer));
					fields.at(-2)!.autoFocus = random(3) > 0;
				}
				if (layer instanceof Dialog) layer.showModal();
				else layer.show();
				steps.push(`${names.get(layer)} in ${names.get(parent) ?? "the page"}`);
				const field = fields[random(fields.length)]!;
				const step = random(6);
				if (step === 0) field.focus();
				else if (step === 1) document.activeElement?.blur();
				else if (step === 2 && fields.indexOf(field) > 1) field.remove();
				else continue;
				steps.push(`${["focus", "blur", "remove"][step]} ${names.get(field)}`);
			}

			const gone = holders[random(holders.length)]!;
			steps.push(`gone: ${names.get(gone) ?? "a part of the page"}`);
			if (closeFirst) {
				for (const layer of topLayerOf(document.root).toReversed()) {
					if (gone.contains(layer)) (layer as Dialog | Popover).close();
				}
			}
			if (random(2)) gone.remove();
			else {
				const parent = gone.parent as Box;
				parent.replaceChildren(...parent.children.filter((child) => child !== gone));
			}
			const active = document.activeElement;
			return { focus: active ? names.get(active) : getLegacyFocus(), steps: steps.join(", ") };
		};

		let kept = 0;
		for (let seed = 1; seed <= 2000; seed++) {
			const closed = leave(seed, true);
			const removed = leave(seed, false);
			assert.strictEqual(removed.focus, closed.focus, `${removed.steps} (seed ${seed})`);
			if (closed.focus !== null) kept++;
		}
		assert.ok(kept > 1000);
	});

	it("dispatches cancelable keydown and paste events along capture, target, and bubble phases", () => {
		const { document } = createHarness();
		const outer = new Box();
		const field = focusableBox();
		outer.append(field);
		document.root.append(outer);
		field.focus();

		const phases: string[] = [];
		outer.addEventListener("keydown", (e) => phases.push(`capture:${e.key}:${e.sequence}`), { capture: true });
		field.addEventListener("keydown", (e) => phases.push(`target:${e.key}:${e.ctrlKey}`));
		outer.addEventListener("keydown", (e) => {
			phases.push(`bubble:${e.key}`);
			e.preventDefault();
		});

		const options = { bubbles: true, cancelable: true };
		const keyAllowed = field.dispatchEvent(
			new TuiKeyboardEvent("keydown", { key: "k", sequence: "\x0b", ctrlKey: true }, options),
		);
		assert.strictEqual(keyAllowed, false);
		assert.deepStrictEqual(phases, ["capture:k:\x0b", "target:k:true", "bubble:k"]);

		let pasted = "";
		outer.addEventListener("paste", (e) => {
			pasted = e.text;
			e.preventDefault();
		});
		const pasteAllowed = field.dispatchEvent(new TuiPasteEvent("line 1\nline 2", options));
		assert.strictEqual(pasteAllowed, false);
		assert.strictEqual(pasted, "line 1\nline 2");
	});

	it("focuses focusable targets on left press while keeping activeElement on non-focusable display clicks", () => {
		const { document, pointer, render } = createHarness(20, 6);
		const fieldA = focusableBox();
		Object.assign(fieldA.style, { height: 1 });
		fieldA.append(new TextBlock("field A"));
		const fieldB = focusableBox();
		Object.assign(fieldB.style, { height: 1 });
		fieldB.append(new TextBlock("field B"));
		const transcript = new TextBlock("plain message");
		document.root.append(fieldA, fieldB, transcript);
		render();

		pointer.handle(press(1, 0), false);
		pointer.handle(release(1, 0), false);
		assert.strictEqual(document.activeElement, fieldA);

		pointer.handle(press(1, 2), false);
		pointer.handle(release(1, 2), false);
		assert.strictEqual(document.activeElement, fieldA);

		fieldB.addEventListener("pointerdown", (e) => e.preventDefault(), { once: true });
		pointer.handle(press(1, 1), false);
		pointer.handle(release(1, 1), false);
		assert.strictEqual(document.activeElement, fieldA);

		pointer.handle(press(1, 1), false);
		pointer.handle(release(1, 1), false);
		assert.strictEqual(document.activeElement, fieldB);
	});

	describe("in ScrollViews", () => {
		const rowsOf = (height: number): Box => {
			const box = new Box();
			box.style.height = height;
			return box;
		};

		/** An element of 3 rows, 8 rows down a view of 4, which is 5 rows down a view of 6 that fills the screen. */
		function inTwoViews(env: ReturnType<typeof createHarness>) {
			const target = focusableBox();
			target.style.height = 3;
			const inner = new ScrollView();
			inner.style.height = 4;
			inner.append(rowsOf(8), target, rowsOf(8));
			const outer = new ScrollView();
			outer.style.height = 6;
			outer.append(rowsOf(5), inner, rowsOf(5));
			env.document.root.append(outer);
			const scrolled = (): number[] => [inner.scrollTop, outer.scrollTop];
			const scroll = (innerTop: number, outerTop: number): void => {
				inner.scrollTop = innerTop;
				outer.scrollTop = outerTop;
				env.render();
			};
			return { target, inner, outer, scrolled, scroll };
		}

		it("scrolls all of them to the element that focus() gives the focus, at once or after the first layout", () => {
			const env = createHarness(20, 6);
			const { target, scrolled, scroll } = inTwoViews(env);
			target.focus();
			env.render();
			assert.deepStrictEqual(scrolled(), [7, 3]);

			target.blur();
			scroll(0, 0);
			target.focus();
			assert.deepStrictEqual(scrolled(), [7, 3]);

			target.blur();
			scroll(12, 9);
			target.focus();
			assert.deepStrictEqual(scrolled(), [8, 5]);
		});

		it("scrolls none of them for a press, or when a dialog gives the focus back", () => {
			const env = createHarness(20, 6);
			const { document, pointer } = env;
			const { target, scrolled, scroll } = inTwoViews(env);
			scroll(5, 3);
			pointer.handle(press(1, 5), false);
			pointer.handle(release(1, 5), false);
			env.render();
			assert.strictEqual(document.activeElement, target);
			assert.deepStrictEqual(scrolled(), [5, 3]);

			const dialog = new Dialog();
			document.root.append(dialog);
			scroll(0, 0);
			dialog.showModal();
			env.render();
			dialog.close();
			env.render();
			assert.strictEqual(document.activeElement, target);
			assert.deepStrictEqual(scrolled(), [0, 0]);
		});

		it("keeps the element in view in a new layout, unless the user scrolled away from it", () => {
			const env = createHarness(20, 6);
			const { target, inner, scrolled, scroll } = inTwoViews(env);
			const above = rowsOf(2);
			target.focus();
			env.render();
			inner.insertBefore(above, inner.children[0]!);
			env.render();
			assert.deepStrictEqual(scrolled(), [9, 3]);

			scroll(0, 0);
			above.style.height = 4;
			env.render();
			assert.deepStrictEqual(scrolled(), [0, 0]);
		});

		it("keeps an element in view that text that does not wrap makes wider than the view", () => {
			const { document, render } = createHarness(20, 6);
			const above = rowsOf(2);
			const card = focusableBox();
			const line = new TextBlock("a line of text that is longer than the view");
			line.style.textWrap = "nowrap";
			card.append(line);
			const view = new ScrollView();
			Object.assign(view.style, { overflowX: "auto", scrollbarWidth: "none", flexBasis: 0, flexGrow: 1 });
			view.append(above, card);
			document.root.append(view);
			render();
			card.focus();
			render();
			assert.strictEqual(view.scrollTop, 0);

			above.style.height = 8;
			render();
			assert.deepStrictEqual([view.scrollTop, view.scrollLeft], [3, 0]);

			view.scrollLeft = 9;
			render();
			assert.strictEqual(view.scrollLeft, 9);
		});
	});

	it("gives a laid-out block one client rect, and none while it is hidden or not in the document", () => {
		const { document, render } = createHarness(10, 6);
		const block = new TextBlock("alpha beta gamma");
		const empty = new Box();
		const parent = new Box();
		parent.append(block, empty);
		assert.deepStrictEqual(block.getClientRects(), []);
		document.root.append(parent);
		assert.deepStrictEqual(block.getClientRects(), []);
		render();

		assert.deepStrictEqual(block.getClientRects(), [{ x: 0, y: 0, width: 10, height: 2 }]);
		assert.deepStrictEqual(empty.getClientRects(), [{ x: 0, y: 2, width: 10, height: 0 }]);
		parent.hidden = true;
		assert.deepStrictEqual(block.getClientRects(), []);
		parent.hidden = false;
		parent.remove();
		assert.deepStrictEqual(block.getClientRects(), []);
	});

	it("fires blur on element removal, ignores hidden modal dialogs, and falls back to host focus when a saved element is removed", () => {
		const { document, render, setLegacyFocus, getLegacyFocus } = createHarness(20, 6);
		const field = focusableBox();
		const outside = focusableBox();
		const dialog = new Dialog();
		const modalInput = focusableBox();
		modalInput.autoFocus = true;
		dialog.append(modalInput);
		document.root.append(field, outside, dialog);
		render();

		const events: string[] = [];
		field.addEventListener("blur", () => events.push("blur"));
		field.addEventListener("focusout", () => events.push("focusout"));
		field.focus();
		setLegacyFocus("owner-component");
		assert.strictEqual(document.activeElement, field);

		dialog.showModal();
		assert.strictEqual(document.activeElement, modalInput);
		assert.deepStrictEqual(events, ["blur", "focusout"]);

		field.remove();
		dialog.close();
		assert.strictEqual(document.activeElement, null);
		assert.strictEqual(getLegacyFocus(), "owner-component");

		const hiddenDialog = new Dialog();
		hiddenDialog.hidden = true;
		document.root.append(hiddenDialog);
		outside.focus();
		hiddenDialog.showModal();
		outside.focus();
		assert.strictEqual(document.activeElement, outside);
		hiddenDialog.close();

		const events2: string[] = [];
		outside.addEventListener("blur", () => events2.push("blur"));
		outside.remove();
		assert.strictEqual(document.activeElement, null);
		assert.deepStrictEqual(events2, ["blur"]);
	});
});
