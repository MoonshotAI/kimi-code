import assert from "node:assert";
import { describe, it } from "node:test";
import { VStack } from "../src/components/v-stack.ts";
import { parseColor } from "../src/colors.ts";
import { DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { type BlockChild, Box, type Element, layoutSymbol, ScrollView } from "../src/dom/element.ts";
import { Popover } from "../src/dom/popover.ts";
import { TextBlock } from "../src/dom/text.ts";
import { Input } from "../src/dom/text-control.ts";
import type { Component, Focusable } from "../src/tui.ts";
import { TestTui } from "./test-tui.ts";

const TAB = "\t";
const SHIFT_TAB = "\x1b[Z";

class Panel implements DomComponent {
	readonly box = new Box();

	[DOM_ELEMENT](): Box {
		return this.box;
	}

	render(): readonly string[] {
		return [];
	}

	invalidate(): void {}
}

/** An input box that is not made of elements, which gets its keys from the screen. */
class OldEditor implements Component, Focusable {
	focused = false;
	readonly inputs: string[] = [];

	render(): readonly string[] {
		return ["old"];
	}

	handleInput(data: string): void {
		this.inputs.push(data);
	}

	invalidate(): void {}
}

function button(): Box {
	const box = new Box();
	box.focusable = true;
	box.style.height = 1;
	return box;
}

function press(tui: TestTui, x: number, y: number): void {
	tui.terminal.sendInput(`\x1b[<0;${x + 1};${y + 1}M`);
	tui.terminal.sendInput(`\x1b[<0;${x + 1};${y + 1}m`);
}

/** Runs a test on a page that shows the elements, and stops its screen after it. */
async function onPage(elements: readonly BlockChild[], run: (tui: TestTui) => Promise<void> | void): Promise<void> {
	const tui = new TestTui(20, 8);
	const panel = new Panel();
	panel.box.append(...elements);
	await tui.start();
	try {
		tui.host.setLayoutRoot(new VStack([panel]));
		await tui.draw();
		await run(tui);
	} finally {
		tui.stop();
	}
}

describe("Tab and Shift+Tab", () => {
	/** The letters of what gets the focus with each key. */
	function walk(tui: TestTui, stops: Readonly<Record<string, Element>>, keys: readonly string[]): string {
		return keys
			.map((key) => {
				tui.terminal.sendInput(key);
				const { activeElement } = tui.document;
				return Object.entries(stops).find(([, element]) => element === activeElement)?.[0] ?? "-";
			})
			.join("");
	}

	it("move the focus in the order of the document, and around at its ends", async () => {
		const [a, b, c] = [button(), button(), button()];
		const group = new Box();
		group.append(b!);
		await onPage([a!, group, c!], (tui) => {
			const stops = { a: a!, b: b!, c: c! };
			assert.strictEqual(walk(tui, stops, [TAB, TAB, TAB, TAB]), "abca");
			assert.strictEqual(walk(tui, stops, [SHIFT_TAB, SHIFT_TAB, SHIFT_TAB, SHIFT_TAB]), "cbac");
		});
	});

	it("start at the last element when Shift+Tab is pressed and nothing has the focus", async () => {
		const [a, b] = [button(), button()];
		await onPage([a!, b!], (tui) => {
			assert.strictEqual(walk(tui, { a: a!, b: b! }, [SHIFT_TAB, SHIFT_TAB]), "ba");
		});
	});

	it("pass by what is hidden, not focusable or not tabbable, and go on from it", async () => {
		const [a, b, c, d] = [button(), button(), button(), button()];
		const hidden = new Box();
		hidden.append(b!);
		hidden.hidden = true;
		c!.tabbable = false;
		await onPage([a!, hidden, c!, new Box(), d!], (tui) => {
			const stops = { a: a!, b: b!, c: c!, d: d! };
			assert.strictEqual(walk(tui, stops, [TAB, TAB, TAB]), "ada");
			c!.focus();
			assert.strictEqual(tui.document.activeElement, c);
			assert.strictEqual(walk(tui, stops, [TAB]), "d");
			c!.focus();
			assert.strictEqual(walk(tui, stops, [SHIFT_TAB]), "a");
		});
	});

	it("leave the focus where it is when there is nowhere else to go", async () => {
		const only = button();
		await onPage([only], (tui) => {
			let blurs = 0;
			only.addEventListener("blur", () => blurs++);
			assert.strictEqual(walk(tui, { a: only }, [TAB, TAB, SHIFT_TAB]), "aaa");
			assert.strictEqual(blurs, 0);
		});
	});

	it("stay in the modal dialog on top, whose own box they pass by", async () => {
		const [outside, a, b] = [button(), button(), button()];
		const dialog = new Dialog();
		assert.deepStrictEqual([dialog.focusable, dialog.tabbable, a!.tabbable], [true, false, true]);
		dialog.append(a!, b!);
		await onPage([outside!, dialog], async (tui) => {
			const stops = { a: a!, b: b!, o: outside!, d: dialog };
			dialog.showModal();
			await tui.draw();
			assert.strictEqual(tui.document.activeElement, a);
			assert.strictEqual(walk(tui, stops, [TAB, TAB, SHIFT_TAB]), "bab");
			dialog.focus();
			assert.strictEqual(walk(tui, stops, [TAB]), "a");
			dialog.close();
			assert.strictEqual(walk(tui, stops, [TAB, TAB]), "oo");
		});
	});

	it("leave the focus on a modal dialog that has nothing to stop at", async () => {
		const outside = button();
		const dialog = new Dialog();
		dialog.append(new TextBlock("text"));
		await onPage([outside, dialog], async (tui) => {
			dialog.showModal();
			await tui.draw();
			assert.strictEqual(walk(tui, { o: outside, d: dialog }, [TAB, SHIFT_TAB]), "dd");
		});
	});

	it("go through an open Popover where it is in the document, and pass by a closed one", async () => {
		const [a, inside, b] = [button(), button(), button()];
		const popover = new Popover();
		popover.append(inside!);
		await onPage([a!, popover, b!], async (tui) => {
			const stops = { a: a!, i: inside!, b: b! };
			assert.strictEqual(walk(tui, stops, [TAB, TAB, TAB]), "aba");
			popover.show();
			await tui.draw();
			assert.strictEqual(walk(tui, stops, [TAB, TAB, TAB]), "iba");
		});
	});

	it("do nothing when a listener cancelled the key, or with another modifier", async () => {
		const [a, b] = [button(), button()];
		await onPage([a!, b!], (tui) => {
			const stops = { a: a!, b: b! };
			a!.focus();
			const cancel = (event: { preventDefault(): void }): void => event.preventDefault();
			tui.document.root.addEventListener("keydown", cancel);
			assert.strictEqual(walk(tui, stops, [TAB, SHIFT_TAB]), "aa");
			tui.document.root.removeEventListener("keydown", cancel);
			assert.strictEqual(walk(tui, stops, ["\x1b[9;5u", "\x1b[9;3u"]), "aa");
			assert.strictEqual(walk(tui, stops, [TAB]), "b");
		});
	});

	it("leave a text control, whose text stays as it is", async () => {
		const [first, second] = [new Input(), new Input()];
		const box = new Box();
		box.append(first!, second!);
		await onPage([box], (tui) => {
			first!.focus();
			tui.terminal.sendInput("x");
			assert.strictEqual(walk(tui, { a: first!, b: second! }, [TAB]), "b");
			tui.terminal.sendInput("y");
			assert.deepStrictEqual([first!.value, second!.value], ["x", "y"]);
		});
	});

	it("show that an element has the focus, which a press does not", async () => {
		const blue = parseColor("#0000ff");
		const [a, b] = [button(), button()];
		for (const box of [a!, b!]) box.style["&:focus-visible"] = { backgroundColor: blue };
		await onPage([a!, b!], async (tui) => {
			const shows = (): boolean[] => [a!, b!].map((box) => box[layoutSymbol].style.backgroundColor === blue);
			press(tui, 1, 1);
			assert.strictEqual(tui.document.activeElement, b);
			assert.deepStrictEqual(shows(), [false, false]);
			tui.terminal.sendInput(TAB);
			assert.strictEqual(tui.document.activeElement, a);
			assert.deepStrictEqual(shows(), [true, false]);
			press(tui, 1, 1);
			assert.deepStrictEqual(shows(), [false, false]);
		});
	});

	it("show, as any key without Ctrl, Alt or Meta does, that a pressed element has the focus", async () => {
		const blue = parseColor("#0000ff");
		const keys: Record<string, [sequence: string, shows: boolean]> = {
			a: ["a", true],
			"Shift+A": ["A", true],
			"an arrow": ["\x1b[B", true],
			"Ctrl+C": ["\x03", false],
			"Ctrl+C in the Kitty protocol": ["\x1b[99;5u", false],
			"Alt+X": ["\x1bx", false],
			"Super+C": ["\x1b[99;9u", false],
			"Ctrl+ArrowDown": ["\x1b[1;5B", false],
		};
		for (const [name, [sequence, expected]] of Object.entries(keys)) {
			const [a, b] = [button(), button()];
			for (const box of [a!, b!]) box.style["&:focus-visible"] = { backgroundColor: blue };
			await onPage([a!, b!], async (tui) => {
				const shows = (box: Box): boolean => box[layoutSymbol].style.backgroundColor === blue;
				let inListener: boolean | undefined;
				b!.addEventListener("keydown", (event) => {
					inListener = shows(b!);
					event.preventDefault();
				});
				press(tui, 1, 1);
				assert.strictEqual(shows(b!), false, name);
				tui.terminal.sendInput(sequence);
				assert.deepStrictEqual([inListener, shows(b!)], [expected, expected], name);
				a!.focus();
				assert.strictEqual(shows(a!), expected, `${name}, then focus()`);
			});
		}
	});

	it("scroll to what gets the focus", async () => {
		const view = new ScrollView();
		view.style.height = 3;
		const stops = Array.from({ length: 6 }, button);
		view.append(...stops);
		await onPage([view], async (tui) => {
			for (let index = 0; index < 5; index++) tui.terminal.sendInput(TAB);
			await tui.draw();
			assert.strictEqual(tui.document.activeElement, stops[4]);
			assert.strictEqual(view.scrollTop, 2);
		});
	});

	it("go to a component that is not made of elements while it has the focus of the screen", async () => {
		const target = button();
		const editor = new OldEditor();
		await onPage([target], (tui) => {
			tui.host.setFocus(editor);
			tui.terminal.sendInput(TAB);
			assert.deepStrictEqual(editor.inputs, [TAB]);
			assert.strictEqual(tui.document.activeElement, null);
		});
	});
});

describe("keys and pastes while no element has the focus", () => {
	it("reach the field that a listener on the root moves the focus to, from the first letter on", async () => {
		const field = new Input();
		await onPage([field], (tui) => {
			const { root } = tui.document;
			root.addEventListener("keydown", (event) => {
				if (event.target === root && event.key.length === 1) field.focus();
			});
			tui.terminal.sendInput("a");
			tui.terminal.sendInput("b");
			assert.strictEqual(tui.document.activeElement, field);
			assert.strictEqual(field.value, "ab");
		});
	});

	it("paste into the field that a listener on the root moves the focus to", async () => {
		const field = new Input();
		await onPage([field], (tui) => {
			const { root } = tui.document;
			root.addEventListener("paste", (event) => {
				if (event.target === root) field.focus();
			});
			tui.terminal.sendInput("\x1b[200~pasted\x1b[201~");
			assert.strictEqual(field.value, "pasted");
		});
	});

	it("do not reach the field when the listener cancelled them", async () => {
		const field = new Input();
		await onPage([field], (tui) => {
			const handle = (event: { preventDefault(): void }): void => {
				event.preventDefault();
				field.focus();
			};
			tui.document.root.addEventListener("keydown", handle, { once: true });
			tui.terminal.sendInput("a");
			assert.strictEqual(tui.document.activeElement, field);
			field.blur();
			tui.document.root.addEventListener("paste", handle, { once: true });
			tui.terminal.sendInput("\x1b[200~pasted\x1b[201~");
			assert.strictEqual(tui.document.activeElement, field);
			assert.strictEqual(field.value, "");
		});
	});

	it("go to the component that has the focus of the screen unless a listener on the root cancelled them", async () => {
		const editor = new OldEditor();
		await onPage([button()], (tui) => {
			tui.host.setFocus(editor);
			const keys: string[] = [];
			tui.document.root.addEventListener("keydown", (event) => {
				keys.push(event.key);
				if (event.key === "b") event.preventDefault();
			});
			for (const key of ["a", "b", "c"]) tui.terminal.sendInput(key);
			assert.deepStrictEqual(keys, ["a", "b", "c"]);
			assert.deepStrictEqual(editor.inputs, ["a", "c"]);
		});
	});
});
