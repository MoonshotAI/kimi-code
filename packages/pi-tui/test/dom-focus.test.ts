import assert from "node:assert";
import { describe, it } from "node:test";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { Box, dispatchEvent } from "../src/dom/element.ts";
import { TuiKeyboardEvent, TuiPasteEvent } from "../src/dom/events.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { DocumentPointer, type PointerInput } from "../src/dom/pointer.ts";
import { Popover } from "../src/dom/popover.ts";
import { TextBlock } from "../src/dom/text.ts";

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

	it("clears activeElement when detached, replaced, hidden, or made non-focusable", () => {
		const { document } = createHarness();
		const wrapper = new Box();
		const a = focusableBox();
		const b = focusableBox();
		const c = focusableBox();
		wrapper.append(a);
		document.root.append(wrapper, b, c);

		a.focus();
		assert.strictEqual(document.activeElement, a);
		wrapper.hidden = true;
		assert.strictEqual(document.activeElement, null);
		wrapper.hidden = false;
		a.focus();
		assert.strictEqual(document.activeElement, a);

		wrapper.replaceChildren();
		assert.strictEqual(document.activeElement, null);

		b.focus();
		assert.strictEqual(document.activeElement, b);
		b.focusable = false;
		assert.strictEqual(document.activeElement, null);

		c.focus();
		assert.strictEqual(document.activeElement, c);
		c.remove();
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

		const keyAllowed = dispatchEvent(
			field,
			new TuiKeyboardEvent("keydown", { key: "k", sequence: "\x0b", ctrlKey: true }),
			true,
		);
		assert.strictEqual(keyAllowed, false);
		assert.deepStrictEqual(phases, ["capture:k:\x0b", "target:k:true", "bubble:k"]);

		let pasted = "";
		outer.addEventListener("paste", (e) => {
			pasted = e.text;
			e.preventDefault();
		});
		const pasteAllowed = dispatchEvent(field, new TuiPasteEvent("line 1\nline 2"), true);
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

	it("computes Element and TextBlock getClientRects for collapsed carets and wrapped ranges", () => {
		const { document, render } = createHarness(10, 6);
		const block = new TextBlock("alpha beta gamma");
		document.root.append(block);
		assert.deepStrictEqual(block.getClientRects(), []);
		render();

		assert.deepStrictEqual(block.getClientRects(), [{ x: 0, y: 0, width: 10, height: 2 }]);
		assert.deepStrictEqual(block.getClientRects(6, 6), [{ x: 6, y: 0, width: 1, height: 1 }]);
		assert.deepStrictEqual(block.getClientRects(6, 16), [
			{ x: 6, y: 0, width: 4, height: 1 },
			{ x: 0, y: 1, width: 5, height: 1 },
		]);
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
