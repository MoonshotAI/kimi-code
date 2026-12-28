import assert from "node:assert";
import { describe, it, type TestContext } from "node:test";
import { notifyDocumentSelectionChange } from "../src/dom/document.ts";
import {
	type BlockChild,
	Box,
	type BoxStyle,
	Dialog,
	type DialogStyle,
	Element,
	type ElementEventMap,
	eventMap,
	Popover,
	type ScrollStyle,
	Span,
	TextBlock,
	TuiCustomEvent,
	TuiDocument,
	TuiEvent,
	TuiKeyboardEvent,
} from "../src/dom/index.ts";

interface ToggleEventMap extends ElementEventMap {
	pressedchange: TuiCustomEvent<{ readonly value: boolean }>;
}

/** A component with an event of its own. */
class Toggle extends Box {
	declare readonly [eventMap]: ToggleEventMap;
	pressed = false;

	toggle(): boolean {
		const value = !this.pressed;
		const event = new TuiCustomEvent("pressedchange", { detail: { value }, cancelable: true });
		if (!this.dispatchEvent(event)) return false;
		this.pressed = value;
		return true;
	}
}

function createDocument(): TuiDocument {
	return new TuiDocument({ requestRender: () => {} });
}

/** The messages of the errors that callbacks threw, which are reported as warnings of the process. */
function collectWarnings(t: TestContext): string[] {
	const messages: string[] = [];
	t.mock.method(process, "emitWarning", (warning: Error) => void messages.push(warning.message));
	return messages;
}

describe("dispatchEvent", () => {
	it("sends a component's own event with its detail to the component only", () => {
		const outer = new Box();
		const toggle = new Toggle();
		outer.append(toggle);
		const seen: unknown[] = [];
		toggle.addEventListener("pressedchange", (event) => {
			const value: boolean = event.detail.value;
			const current: Toggle = event.currentTarget;
			seen.push([event.type, value, current === toggle, event.target === toggle, event.bubbles, current.pressed]);
		});
		(outer as Toggle).addEventListener("pressedchange", () => seen.push("outer"));
		assert.strictEqual(toggle.toggle(), true);
		assert.deepStrictEqual(seen, [["pressedchange", true, true, true, false, false]]);
		assert.strictEqual(toggle.pressed, true);
	});

	it("returns false when a listener cancelled an event that can be cancelled", () => {
		const toggle = new Toggle();
		toggle.addEventListener("pressedchange", (event) => event.preventDefault());
		assert.strictEqual(toggle.toggle(), false);
		assert.strictEqual(toggle.pressed, false);

		const fixed = new TuiCustomEvent("pressedchange", { detail: { value: true } });
		assert.strictEqual(toggle.dispatchEvent(fixed), true);
		assert.strictEqual(fixed.defaultPrevented, false);
	});

	it("goes down and back up for an event that bubbles, and only down for one that does not", () => {
		const outer = new Box();
		const inner = new Box();
		outer.append(inner);
		const log: string[] = [];
		for (const [name, element] of Object.entries({ outer, inner })) {
			element.addEventListener("input", () => log.push(`${name} up`));
			element.addEventListener("input", () => log.push(`${name} down`), { capture: true });
		}
		inner.dispatchEvent(new TuiEvent("input", { bubbles: true }));
		assert.deepStrictEqual(log.splice(0), ["outer down", "inner down", "inner up", "outer up"]);
		inner.dispatchEvent(new TuiEvent("input"));
		assert.deepStrictEqual(log.splice(0), ["outer down", "inner down", "inner up"]);
	});

	it("lets same-target non-capture listeners run after capture stopPropagation unless stopImmediatePropagation is called", () => {
		const outer = new Box();
		const inner = new Box();
		outer.append(inner);
		const log: string[] = [];
		inner.addEventListener(
			"input",
			(event) => {
				log.push("inner capture");
				event.stopPropagation();
			},
			{ capture: true },
		);
		inner.addEventListener("input", () => log.push("inner bubble"));
		outer.addEventListener("input", () => log.push("outer bubble"));
		inner.dispatchEvent(new TuiEvent("input", { bubbles: true }));
		assert.deepStrictEqual(log.splice(0), ["inner capture", "inner bubble"]);

		const doc = createDocument();
		doc.addEventListener(
			"selectionchange",
			(event) => {
				log.push("doc capture");
				event.stopPropagation();
			},
			{ capture: true },
		);
		doc.addEventListener("selectionchange", () => log.push("doc bubble"));
		doc.dispatchEvent(new TuiEvent("selectionchange"));
		assert.deepStrictEqual(log.splice(0), ["doc capture", "doc bubble"]);
	});

	it("calls the listeners of a key without what the document does by default", () => {
		const document = createDocument();
		const first = new Box();
		const second = new Box();
		first.focusable = second.focusable = true;
		document.root.append(first, second);
		first.focus();
		const keys: string[] = [];
		document.root.addEventListener("keydown", (event) => keys.push(event.key));
		assert.strictEqual(first.dispatchEvent(new TuiKeyboardEvent("keydown", { key: "Tab", sequence: "\t" })), true);
		assert.deepStrictEqual(keys, ["Tab"]);
		assert.strictEqual(document.activeElement, first);
	});

	it("can send an event again once it was sent, and not while it is being sent", (t) => {
		const messages = collectWarnings(t);
		const box = new Box();
		const event = new TuiEvent("input", { bubbles: true });
		let calls = 0;
		box.addEventListener("input", (sent) => {
			calls++;
			sent.stopPropagation();
			if (calls === 1) box.dispatchEvent(event);
		});
		box.dispatchEvent(event);
		assert.deepStrictEqual(messages, ["The input event is being dispatched already"]);
		assert.strictEqual(event.currentTarget, null);
		assert.strictEqual(event.target, box);
		box.dispatchEvent(event);
		assert.strictEqual(calls, 2);
	});

	it("goes on after a listener that throws, and reports the error as a warning", (t) => {
		const messages = collectWarnings(t);
		const outer = new Box();
		const inner = new Box();
		outer.append(inner);
		const log: string[] = [];
		inner.addEventListener("input", () => {
			throw new Error("listener failed");
		});
		inner.addEventListener("input", (event) => {
			log.push("inner");
			event.preventDefault();
		});
		outer.addEventListener("input", () => log.push("outer"));
		assert.strictEqual(inner.dispatchEvent(new TuiEvent("input", { bubbles: true, cancelable: true })), false);
		assert.deepStrictEqual(log, ["inner", "outer"]);
		assert.deepStrictEqual(messages, ["listener failed"]);
	});

	it("types the events of a Dialog and a Popover", () => {
		for (const layer of [new Dialog(), new Popover()] as const) {
			const seen: boolean[] = [];
			const listener = (event: TuiEvent): void => void seen.push(event.target === layer);
			layer.addEventListener("close", listener);
			layer.dispatchEvent(new TuiEvent("close"));
			assert.deepStrictEqual(seen, [true]);
		}
	});
});

describe("the events of a TuiDocument", () => {
	it("tell its listeners that the selection changed", () => {
		const document = createDocument();
		const seen: unknown[] = [];
		const abort = new AbortController();
		const listener = (event: TuiEvent<TuiDocument, TuiDocument>): void => {
			seen.push([event.type, event.target === document, event.currentTarget === document, event.bubbles]);
		};
		document.addEventListener("selectionchange", listener);
		document.addEventListener("selectionchange", listener);
		document.addEventListener("selectionchange", () => seen.push("once"), { once: true });
		document.addEventListener("selectionchange", () => seen.push("signal"), { signal: abort.signal });

		notifyDocumentSelectionChange(document);
		assert.deepStrictEqual(seen.splice(0), [["selectionchange", true, true, false], "once", "signal"]);
		abort.abort();
		document.dispatchEvent(new TuiEvent<TuiDocument, TuiDocument, "selectionchange">("selectionchange"));
		assert.deepStrictEqual(seen.splice(0), [["selectionchange", true, true, false]]);
		document.removeEventListener("selectionchange", listener);
		notifyDocumentSelectionChange(document);
		assert.deepStrictEqual(seen, []);
	});

	it("do not reach another document", () => {
		const first = createDocument();
		const second = createDocument();
		let calls = 0;
		first.addEventListener("selectionchange", () => calls++);
		notifyDocumentSelectionChange(second);
		assert.strictEqual(calls, 0);
	});
});

describe("the types of the DOM", () => {
	// Never called: a type checker decides whether this holds, as each @ts-expect-error has to have an error under it.
	const check = (box: Box, block: TextBlock, span: Span, element: Element, toggle: Toggle, dialog: Dialog): void => {
		box.append(new TextBlock(), new Box(), dialog, element);
		box.prepend(element);
		box.insertBefore(block, null);
		box.replaceChildren(toggle, element);
		// @ts-expect-error A Box does not take a Span.
		box.append(span);
		// @ts-expect-error A Box does not take a Span.
		box.prepend(new Span());
		// @ts-expect-error A Box does not take a Span.
		box.insertBefore(span, null);
		// @ts-expect-error A Box does not take a Span.
		box.replaceChildren(block, span);
		// @ts-expect-error A Box does not take a string.
		box.append("text");
		// @ts-expect-error A Span is no child of a Box.
		const child: BlockChild = span;

		box.before(block, dialog);
		box.after(element);
		box.replaceWith(block);
		span.before("text", new Span());
		span.after("text");
		span.replaceWith(new Span(), "text");
		// @ts-expect-error A Span does not go next to a Box.
		box.before(span);
		// @ts-expect-error A string does not go next to a TextBlock.
		block.after("text");
		// @ts-expect-error A Box does not go next to a Span.
		span.replaceWith(box);

		new TuiCustomEvent("pressedchange", { detail: 1 });
		// @ts-expect-error A native event carries no detail.
		new TuiCustomEvent("click", { detail: 1 });
		// @ts-expect-error A native event carries no detail.
		new TuiCustomEvent("close", { detail: 1 });
		// @ts-expect-error A component's own event does not bubble.
		new TuiCustomEvent("pressedchange", { detail: 1, bubbles: true });
		// @ts-expect-error A component's own event has a detail.
		new TuiCustomEvent("pressedchange", {});

		toggle.dispatchEvent(new TuiCustomEvent("pressedchange", { detail: { value: true } }));
		// @ts-expect-error The detail is not what the map of the component says.
		toggle.dispatchEvent(new TuiCustomEvent("pressedchange", { detail: { value: 1 } }));
		// @ts-expect-error The component does not send this event.
		toggle.dispatchEvent(new TuiCustomEvent("othername", { detail: { value: true } }));
		// @ts-expect-error A Box does not send this event.
		box.addEventListener("pressedchange", () => {});
		// @ts-expect-error A Box does not close.
		box.dispatchEvent(new TuiEvent("close"));
		dialog.dispatchEvent(new TuiEvent("close"));

		const style: BoxStyle = { "&:hover": { gap: 1 }, "&:active": { borderStyle: "solid" } };
		// @ts-expect-error A state has no states of its own.
		style["&:hover"] = { "&:active": { gap: 1 } };
		// @ts-expect-error There is no such state.
		const other: BoxStyle = { "&:focus": { gap: 1 } };
		const view: ScrollStyle = { scrollbarGutter: "stable", "&:hover": { scrollbarGutter: "auto" } };
		// @ts-expect-error The width of a scroll bar cannot be set.
		view.scrollbarWidth = "none";
		// @ts-expect-error A dialog goes where the screen puts it, in any state.
		const placed: DialogStyle = { "&:hover": { top: 1 } };
		// @ts-expect-error There is no such value.
		style.justifyContent = "space-around";

		// @ts-expect-error An element has a parentElement.
		void box.parent;
		// @ts-expect-error document.activeElement says which element has the focus.
		void box.isFocused;
		// @ts-expect-error "&:focus-within" styles what holds the focus.
		void box.hasFocusWithin;
		void [child, other, placed];
	};

	it("keeps a Span out of a Box where the types were left out too", () => {
		assert.strictEqual(typeof check, "function");
		const box = new Box();
		for (const put of ["append", "prepend", "replaceChildren"] as const) {
			const span = new Span() as unknown as BlockChild;
			assert.throws(() => box[put](span), /A Span can only be put in a TextBlock or a Span/);
		}
		assert.strictEqual(box.children.length, 0);
		assert.ok(box instanceof Element);
	});
});
