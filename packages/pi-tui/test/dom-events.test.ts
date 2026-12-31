import assert from "node:assert";
import { getEventListeners } from "node:events";
import { describe, it } from "node:test";
import { Box, Dialog, TextArea, TuiCustomEvent, TuiEvent, TuiEventTarget } from "../src/dom/index.ts";
import { TestTui } from "./test-tui.ts";

const names = new Map<unknown, string>();

function tree() {
	const elements = { root: new Box(), parent: new Box(), target: new Box() };
	for (const [name, element] of Object.entries(elements)) names.set(element, name);
	elements.root.append(elements.parent);
	elements.parent.append(elements.target);
	return elements;
}

describe("dom events", () => {
	it("run capture listeners from the root to the target, then the target's other listeners, then its ancestors' if they bubble", () => {
		const elements = tree();
		const { target } = elements;
		const heard: string[] = [];
		for (const [name, element] of Object.entries(elements)) {
			element.addEventListener("click", (event) => heard.push(`${name} bubble ${event.eventPhase}`));
			element.addEventListener("click", (event) => heard.push(`${name} capture ${event.eventPhase}`), {
				capture: true,
			});
		}
		const event = new TuiEvent("click", { bubbles: true });
		target.dispatchEvent(event);
		assert.deepStrictEqual(heard.splice(0), [
			"root capture 1",
			"parent capture 1",
			"target capture 2",
			"target bubble 2",
			"parent bubble 3",
			"root bubble 3",
		]);
		assert.strictEqual(event.eventPhase, TuiEvent.NONE);
		assert.strictEqual(event.currentTarget, null);
		assert.strictEqual(event.target, target);

		target.dispatchEvent(new TuiEvent("click"));
		assert.deepStrictEqual(heard, ["root capture 1", "parent capture 1", "target capture 2", "target bubble 2"]);

		for (const { NONE, CAPTURING_PHASE, AT_TARGET, BUBBLING_PHASE } of [TuiEvent, event]) {
			assert.deepStrictEqual([NONE, CAPTURING_PHASE, AT_TARGET, BUBBLING_PHASE], [0, 1, 2, 3]);
		}
	});

	it("stop after the listeners of the same element and phase, or at once with stopImmediatePropagation()", () => {
		for (const [at, phase, stop, expected] of [
			["root", "capture", "stopPropagation", ["root capture"]],
			["target", "capture", "stopPropagation", ["root capture", "parent capture", "target capture"]],
			["target", "bubble", "stopPropagation", ["root capture", "parent capture", "target capture", "target bubble"]],
			["target", "capture", "stopImmediatePropagation", ["root capture", "parent capture"]],
		] as const) {
			const elements = tree();
			const heard: string[] = [];
			elements[at].addEventListener("click", (event) => event[stop](), { capture: phase === "capture" });
			for (const [name, element] of Object.entries(elements)) {
				element.addEventListener("click", () => heard.push(`${name} capture`), { capture: true });
				element.addEventListener("click", () => heard.push(`${name} bubble`));
			}
			elements.target.dispatchEvent(new TuiEvent("click", { bubbles: true }));
			assert.deepStrictEqual(heard, expected, `${stop}() in ${at} ${phase}`);
		}
	});

	it("can be dispatched again after a listener stopped them, and stay canceled", () => {
		for (const stop of ["stopPropagation", "stopImmediatePropagation"] as const) {
			const { root, parent, target } = tree();
			const heard: string[] = [];
			target.addEventListener("click", (event) => {
				event[stop]();
				event.preventDefault();
			});
			parent.addEventListener("click", () => heard.push("parent"));
			parent.addEventListener("click", () => heard.push("parent again"));
			root.addEventListener("click", () => heard.push("root"));
			const event = new TuiEvent("click", { bubbles: true, cancelable: true });
			assert.strictEqual(target.dispatchEvent(event), false);
			assert.deepStrictEqual(heard, []);

			assert.strictEqual(parent.dispatchEvent(event), false);
			assert.deepStrictEqual(heard, ["parent", "parent again", "root"], stop);
			assert.strictEqual(event.target, parent);
			assert.strictEqual(event.defaultPrevented, true);
		}
	});

	it("cannot be dispatched during their own dispatch, which goes on undisturbed", () => {
		const { root, parent, target } = tree();
		const errors: unknown[] = [];
		const states: unknown[] = [];
		const record = (event: TuiEvent) => {
			states.push([names.get(event.target), names.get(event.currentTarget), event.eventPhase]);
		};
		parent.addEventListener("click", (event) => {
			try {
				root.dispatchEvent(event);
			} catch (error) {
				errors.push(error);
			}
		});
		parent.addEventListener("click", record);
		root.addEventListener("click", record);
		target.dispatchEvent(new TuiEvent("click", { bubbles: true }));
		const [error] = errors;
		assert.ok(error instanceof DOMException);
		assert.strictEqual(error.name, "InvalidStateError");
		assert.deepStrictEqual(states, [
			["target", "parent", TuiEvent.BUBBLING_PHASE],
			["target", "root", TuiEvent.BUBBLING_PHASE],
		]);
	});

	it("keep their path until the dispatch ends, whatever a listener does to the tree or to the array from composedPath()", () => {
		const { root, target } = tree();
		const paths: unknown[] = [];
		const record = (event: TuiEvent) => paths.push(event.composedPath().map((element) => names.get(element)));
		target.addEventListener("click", (event) => {
			target.remove();
			event.composedPath().pop();
		});
		target.addEventListener("click", record);
		root.addEventListener("click", record);
		const event = new TuiEvent("click", { bubbles: true });
		assert.deepStrictEqual(event.composedPath(), []);
		target.dispatchEvent(event);
		assert.deepStrictEqual(paths, [
			["target", "parent", "root"],
			["target", "parent", "root"],
		]);
		assert.deepStrictEqual(event.composedPath(), []);
	});

	it("go on to the target and back up to the root after a capture listener on an ancestor takes the target out of the tree", () => {
		const elements = tree();
		const { root, target } = elements;
		const heard: unknown[] = [];
		const record = (event: TuiEvent) => {
			const path = event.composedPath().map((element) => names.get(element));
			heard.push([names.get(event.currentTarget), event.eventPhase, path]);
		};
		root.addEventListener("click", () => target.remove(), { capture: true });
		for (const element of Object.values(elements)) {
			element.addEventListener("click", record, { capture: true });
			element.addEventListener("click", record);
		}
		target.dispatchEvent(new TuiEvent("click", { bubbles: true }));
		const path = ["target", "parent", "root"];
		assert.deepStrictEqual(heard, [
			["root", TuiEvent.CAPTURING_PHASE, path],
			["parent", TuiEvent.CAPTURING_PHASE, path],
			["target", TuiEvent.AT_TARGET, path],
			["target", TuiEvent.AT_TARGET, path],
			["parent", TuiEvent.BUBBLING_PHASE, path],
			["root", TuiEvent.BUBBLING_PHASE, path],
		]);
	});

	it("are canceled by preventDefault() only when they are cancelable", () => {
		const { target } = tree();
		target.addEventListener("click", (event) => event.preventDefault());
		for (const cancelable of [true, false]) {
			const event = new TuiEvent("click", { cancelable });
			assert.strictEqual(target.dispatchEvent(event), !cancelable);
			assert.strictEqual(event.defaultPrevented, cancelable);
		}
	});

	it("treat true as { capture: true } when listeners are added and removed", () => {
		const { parent, target } = tree();
		const phases: number[] = [];
		const listener = (event: TuiEvent) => phases.push(event.eventPhase);
		const dispatch = () => {
			target.dispatchEvent(new TuiEvent("click", { bubbles: true }));
			return phases.splice(0);
		};
		for (const capture of [true, { capture: true }]) {
			parent.addEventListener("click", listener, true);
			assert.deepStrictEqual(dispatch(), [TuiEvent.CAPTURING_PHASE]);
			parent.addEventListener("click", listener, { capture: true });
			parent.removeEventListener("click", listener);
			assert.deepStrictEqual(dispatch(), [TuiEvent.CAPTURING_PHASE]);
			parent.removeEventListener("click", listener, capture);
			assert.deepStrictEqual(dispatch(), []);
		}
	});

	it("run a listener with this set to the element it listens on", () => {
		const { parent, target } = tree();
		const receivers: unknown[] = [];
		parent.addEventListener("click", function (this: unknown) {
			receivers.push(names.get(this));
		});
		target.dispatchEvent(new TuiEvent("click", { bubbles: true }));
		assert.deepStrictEqual(receivers, ["parent"]);
	});

	it("reach the other listeners when some throw, and report each error as an uncaught exception", async (t) => {
		const { parent, target } = tree();
		const errors = [new Error("first"), new Error("second")];
		const uncaught: unknown[] = [];
		const heard: string[] = [];
		for (const error of errors) {
			target.addEventListener("click", () => {
				throw error;
			});
		}
		target.addEventListener("click", () => heard.push("target"));
		parent.addEventListener("click", () => heard.push("parent"));
		process.setUncaughtExceptionCaptureCallback((error) => uncaught.push(error));
		try {
			assert.strictEqual(target.dispatchEvent(new TuiEvent("click", { bubbles: true })), true);
			await t.waitFor(() => assert.deepStrictEqual(uncaught, errors));
		} finally {
			process.setUncaughtExceptionCaptureCallback(null);
		}
		assert.deepStrictEqual(heard, ["target", "parent"]);
	});

	it("are created with the current time, untrusted, and neither bubbling nor cancelable unless asked to be", () => {
		const before = performance.now();
		const event = new TuiEvent("click");
		const after = performance.now();
		assert.deepStrictEqual(
			[event.type, event.bubbles, event.cancelable, event.isTrusted],
			["click", false, false, false],
		);
		assert.ok(before <= event.timeStamp && event.timeStamp <= after);
		for (const options of [
			{ bubbles: true, cancelable: false },
			{ bubbles: false, cancelable: true },
		]) {
			const { bubbles, cancelable } = new TuiEvent("click", options);
			assert.deepStrictEqual({ bubbles, cancelable }, options);
		}
	});

	it("carry the detail of a TuiCustomEvent, which is null unless given", () => {
		const { parent, target } = tree();
		const details: unknown[] = [];
		parent.addEventListener("tabchange", (event) => {
			details.push((event as TuiCustomEvent).detail);
			event.preventDefault();
		});
		const tab = { name: "models" };
		for (const init of [{ detail: tab }, { detail: 0 }, {}]) {
			const event = new TuiCustomEvent<unknown>("tabchange", { bubbles: true, cancelable: true, ...init });
			assert.strictEqual(target.dispatchEvent(event), false);
		}
		assert.strictEqual(details[0], tab);
		assert.deepStrictEqual(details, [tab, 0, null]);
	});

	it("can be dispatched to any TuiEventTarget, and every element is one", () => {
		class Model extends TuiEventTarget {}
		const model = new Model();
		names.set(model, "model");
		const heard: unknown[] = [];
		const listener = (event: TuiEvent<unknown, unknown>) => {
			heard.push([names.get(event.target), names.get(event.currentTarget), event.eventPhase]);
		};
		model.addEventListener("change", listener);
		model.dispatchEvent(new TuiEvent("change", { bubbles: true }));
		model.removeEventListener("change", listener);
		model.dispatchEvent(new TuiEvent("change", { bubbles: true }));
		assert.deepStrictEqual(heard, [["model", "model", TuiEvent.AT_TARGET]]);
		assert.ok(new Box() instanceof TuiEventTarget);
	});

	it("are trusted, and bubble and are cancelable as in a browser, when the document sends them, and lose that trust in dispatchEvent()", async () => {
		const expected: Record<string, object> = {};
		for (const [bubbles, cancelable, types] of [
			[true, true, ["pointerdown", "pointermove", "pointerup", "click", "wheel", "keydown", "paste"]],
			[true, false, ["focusin", "focusout", "input"]],
			[false, true, ["cancel"]],
			[false, false, ["pointerenter", "pointerleave", "focus", "blur", "scroll", "close"]],
		] as const) {
			for (const type of types) expected[type] = { bubbles, cancelable, isTrusted: true };
		}
		const sequences = {
			move: "\x1b[<35;11;5M",
			press: "\x1b[<0;11;5M",
			release: "\x1b[<0;11;5m",
			key: "a",
			paste: "\x1b[200~1\n2\n3\x1b[201~",
			wheel: "\x1b[<64;11;5M",
			escape: "\x1b",
		};
		const tui = new TestTui(20, 9);
		try {
			const { root } = tui.document;
			const dialog = new Dialog();
			const field = new TextArea();
			field.style.height = 2;
			dialog.append(field);
			root.append(dialog);
			root.addEventListener("click", () => dialog.showModal());
			const sent: Record<string, object> = {};
			const events: TuiEvent<unknown, unknown>[] = [];
			const record = (event: TuiEvent<unknown, unknown>) => {
				const { type, bubbles, cancelable, isTrusted } = event;
				sent[type] = { bubbles, cancelable, isTrusted };
				events.push(event);
			};
			for (const type of Object.keys(expected)) root.addEventListener(type, record, { capture: true });
			await tui.start();
			for (const data of Object.values(sequences)) {
				tui.terminal.sendInput(data);
				await tui.draw();
			}
			assert.deepStrictEqual(sent, expected);

			const event = events[0]!;
			new Box().dispatchEvent(event);
			assert.strictEqual(event.isTrusted, false);
		} finally {
			tui.stop();
		}
	});

	it("cannot be dispatched by a listener while the document sends them, and stay trusted for the listeners after it", async () => {
		const tui = new TestTui(20, 9);
		try {
			const { root } = tui.document;
			const errors: unknown[] = [];
			const trusted: boolean[] = [];
			root.addEventListener("click", (event) => {
				try {
					root.dispatchEvent(event);
				} catch (error) {
					errors.push(error);
				}
			});
			root.addEventListener("click", (event) => trusted.push(event.isTrusted));
			await tui.start();
			tui.terminal.sendInput("\x1b[<0;11;5M");
			tui.terminal.sendInput("\x1b[<0;11;5m");
			const [error] = errors;
			assert.ok(error instanceof DOMException);
			assert.strictEqual(error.name, "InvalidStateError");
			assert.deepStrictEqual(trusted, [true]);
		} finally {
			tui.stop();
		}
	});

	it("run the listeners an element has when each phase reaches it, less those removed since", () => {
		const { parent, target } = tree();
		const heard: string[] = [];
		const addedInCapture = () => heard.push("added in capture");
		const addedToTarget = () => heard.push("added to target");
		const addedToParent = () => heard.push("added to parent");
		const removed = () => heard.push("removed");
		const repeated = () => heard.push("repeated");
		const controller = new AbortController();
		target.addEventListener("click", () => target.addEventListener("click", addedInCapture), { capture: true });
		target.addEventListener("click", () => {
			heard.push("first");
			target.addEventListener("click", addedToTarget);
			parent.addEventListener("click", addedToParent);
			target.removeEventListener("click", removed);
			controller.abort();
		});
		target.addEventListener("click", removed);
		target.addEventListener("click", () => heard.push("aborted"), { signal: controller.signal });
		target.addEventListener("click", () => heard.push("once"), { once: true });
		target.addEventListener("click", repeated);
		target.addEventListener("click", repeated);
		target.dispatchEvent(new TuiEvent("click", { bubbles: true }));
		assert.deepStrictEqual(heard.splice(0), ["first", "once", "repeated", "added in capture", "added to parent"]);

		target.dispatchEvent(new TuiEvent("click", { bubbles: true }));
		assert.deepStrictEqual(heard, [
			"first",
			"repeated",
			"added in capture",
			"added to target",
			"added to parent",
		]);
	});

	it("never reach a listener that was added with an aborted signal", () => {
		const { target } = tree();
		const heard: string[] = [];
		target.addEventListener("click", () => heard.push("aborted"), { signal: AbortSignal.abort() });
		target.addEventListener("click", () => heard.push("other"));
		target.dispatchEvent(new TuiEvent("click"));
		assert.deepStrictEqual(heard, ["other"]);
	});

	it("no longer reach a listener once the first abort listener of its signal runs, unless that adds it again", () => {
		const { target } = tree();
		const heard: string[] = [];
		const listener = () => heard.push("listener");
		const dispatch = () => target.dispatchEvent(new TuiEvent("click"));
		for (const [name, onAbort, expected] of [
			["dispatch", dispatch, []],
			["stop", (event: Event) => event.stopImmediatePropagation(), []],
			["add again", () => target.addEventListener("click", listener), ["listener"]],
		] as const) {
			const controller = new AbortController();
			controller.signal.addEventListener("abort", onAbort);
			target.addEventListener("click", listener, { signal: controller.signal });
			controller.abort();
			dispatch();
			assert.deepStrictEqual(heard.splice(0), expected, name);
		}
	});

	it("still reach a listener when a source of its AbortSignal.any() signal sends abort, but not when that signal does", () => {
		const { target } = tree();
		const source = new AbortController();
		const signal = AbortSignal.any([source.signal]);
		const heard: string[] = [];
		target.addEventListener("click", () => heard.push("listener"), { signal });
		for (const [name, sender] of Object.entries({ source: source.signal, combined: signal })) {
			sender.addEventListener("abort", () => {
				heard.push(name);
				target.dispatchEvent(new TuiEvent("click"));
			});
		}
		source.abort();
		assert.deepStrictEqual(heard, ["source", "listener", "combined"]);
	});

	it("still reach a listener after code dispatches an abort event on its signal, until the signal aborts", () => {
		const { target } = tree();
		const controller = new AbortController();
		const { signal } = controller;
		const heard: string[] = [];
		target.addEventListener("click", () => heard.push("listener"), { signal });
		signal.dispatchEvent(new Event("abort"));
		target.dispatchEvent(new TuiEvent("click"));
		assert.deepStrictEqual(heard.splice(0), ["listener"]);

		controller.abort();
		target.dispatchEvent(new TuiEvent("click"));
		assert.deepStrictEqual(heard, []);
		assert.deepStrictEqual(getEventListeners(signal, "abort"), []);
	});
});
