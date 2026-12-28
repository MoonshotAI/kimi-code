import assert from "node:assert";
import { describe, it } from "node:test";
import { ScrollView } from "../src/components/scroll-view.ts";
import { Text } from "../src/components/text.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { Box } from "../src/dom/element.ts";
import { Popover } from "../src/dom/popover.ts";
import { TextBlock } from "../src/dom/text.ts";
import { Input, TextArea } from "../src/dom/text-control.ts";
import type { Component } from "../src/tui.ts";
import { TestTui } from "./test-tui.ts";

class Keys implements Component {
	readonly keys: string[] = [];

	render(): readonly string[] {
		return ["keys"];
	}

	invalidate(): void {}

	handleInput(data: string): void {
		this.keys.push(data);
	}
}

/** A screen with a component that has the focus, and a dialog over it with two fields, the first focused. */
async function openDialog() {
	const tui = new TestTui(60, 14);
	const legacy = new Keys();
	tui.host.addChild(legacy);
	tui.host.setFocus(legacy);
	await tui.start();
	const dialog = new Dialog();
	const first = new Input();
	const second = new TextArea();
	second.style.height = 3;
	dialog.append(first, second);
	tui.document.root.append(dialog);
	dialog.showModal();
	await tui.draw();
	const send = async (data: string) => {
		tui.terminal.sendInput(data);
		await tui.flush();
	};
	return { tui, legacy, dialog, first, second, send };
}

const PASTE = (text: string) => `\x1b[200~${text}\x1b[201~`;

describe("TuiDomScreen keys and pastes for an Input or TextArea", () => {
	it("types and pastes into the field that a listener moves the focus to", async () => {
		const { tui, first, second, send } = await openDialog();
		first.addEventListener("keydown", () => second.focus());
		await send("ab");
		assert.deepStrictEqual([first.value, second.value], ["", "ab"]);

		second.addEventListener("paste", () => first.focus());
		await send(PASTE("cd"));
		assert.deepStrictEqual([first.value, second.value], ["cd", "ab"]);

		second.focus();
		second.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
		await send("ef");
		assert.deepStrictEqual([first.value, second.value], ["cd", "abf"]);
		tui.stop();
	});

	it("types and pastes nowhere when a listener moves the focus to something else", async () => {
		for (const input of ["q", PASTE("q")]) {
			const { tui, legacy, dialog, first, second, send } = await openDialog();
			const inputs: string[] = [];
			dialog.addEventListener("input", () => inputs.push("input"));
			const box = new Box();
			box.focusable = true;
			dialog.append(box);
			for (const type of ["keydown", "paste"] as const) first.addEventListener(type, () => box.focus(), { once: true });
			await send(input);
			assert.strictEqual(tui.document.activeElement, box);

			first.focus();
			for (const type of ["keydown", "paste"] as const) first.addEventListener(type, () => dialog.close(), { once: true });
			await send(input);
			assert.strictEqual(dialog.open, false);
			assert.deepStrictEqual([first.value, second.value, inputs, legacy.keys], ["", "", [], []]);

			await send("x");
			assert.deepStrictEqual(legacy.keys, ["x"]);
			tui.stop();
		}
	});

	it("breaks the line once for a carriage return and a newline in one chunk", async () => {
		const { tui, second, send } = await openDialog();
		second.focus();
		await send("one\r\ntwo");
		assert.strictEqual(second.value, "one\ntwo");
		tui.stop();
	});

	it("reads the Ctrl+letter key codes that tmux writes into a paste as the characters they stand for", async () => {
		const { tui, first, second, send } = await openDialog();
		const pasted: string[] = [];
		second.addEventListener("paste", (event) => pasted.push(event.text));
		second.focus();
		await send(PASTE("one\x1b[106;5utwo\x1b[105;5uthree\x1b[109;5ufour\x1b[74;5ufive\x1b[13usix"));
		assert.strictEqual(second.value, "one\ntwo\tthree\nfour\nfive\nsix");
		assert.deepStrictEqual(pasted, [second.value]);

		first.focus();
		await send(PASTE("one\x1b[106;5utwo"));
		assert.strictEqual(first.value, "onetwo");
		tui.stop();
	});

	it("sends the scroll event of a TextArea after the frame that scrolled it to the caret is on the screen", async () => {
		const { tui, dialog, second, send } = await openDialog();
		dialog.style.width = 20;
		second.focus();
		const events: [scrollTop: number, onScreen: boolean][] = [];
		second.addEventListener("scroll", () => {
			events.push([second.scrollTop, tui.writes.some((data) => data.includes("last"))]);
		});
		await send(PASTE("1\n2\n3\n4\nlast"));
		await tui.draw();
		assert.deepStrictEqual(events, [[2, true]]);
		tui.stop();
	});
});

/** SGR mouse reports, at 0-based screen coordinates. */
const press = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}M`;
const drag = (x: number, y: number) => `\x1b[<32;${x + 1};${y + 1}M`;
const release = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}m`;

const SELECT_BACK = "\x1b[1;2D";
const LEFT = "\x1b[D";
const HOME = "\x1b[H";

/** A page of text above two fields, the first focused; `where` says whether they are in the document or in a dialog. */
async function openPage(where: "document" | "dialog") {
	const tui = new TestTui(40, 10, { copyOnSelect: false });
	tui.host.setShowHardwareCursor(true);
	await tui.start();
	const page = new TextBlock("alpha beta gamma");
	const first = new Input();
	const second = new TextArea();
	second.style.height = 2;
	first.value = "one two";
	second.value = "red green";
	const parts = [page, first, second];
	if (where === "dialog") {
		const dialog = new Dialog();
		dialog.append(...parts);
		tui.document.root.append(dialog);
		dialog.showModal();
	} else {
		tui.document.root.append(...parts);
	}
	first.focus();
	await tui.draw();
	const at = (text: string) => {
		const y = tui.screen().findIndex((line) => line.includes(text));
		assert.notStrictEqual(y, -1, `"${text}" is on the screen`);
		return { x: tui.screen()[y]!.indexOf(text), y };
	};
	const send = async (...inputs: string[]) => {
		for (const input of inputs) {
			tui.terminal.sendInput(input);
			await tui.flush();
		}
	};
	const select = async (text: string) => {
		const { x, y } = at(text);
		await send(press(x, y), drag(x + text.length, y), release(x + text.length, y));
	};
	const doubleClick = async (text: string) => {
		const { x, y } = at(text);
		await send(press(x, y), release(x, y), press(x, y), release(x, y));
	};
	/** The text drawn as selected anywhere on the screen. */
	const highlighted = () => {
		let text = "";
		for (let y = 0; y < 10; y++) {
			for (let x = 0; x < 40; x++) {
				const cell = tui.cell(x, y);
				if (cell.inverse) text += cell.chars;
			}
		}
		return text.trim();
	};
	return { tui, first, second, send, select, doubleClick, highlighted };
}

describe("TuiDomScreen selection in the text and in its fields", () => {
	for (const where of ["document", "dialog"] as const) {
		it(`keeps one selection, the last one made, in a ${where}`, async () => {
			const { tui, first, second, send, select, doubleClick, highlighted } = await openPage(where);
			const expectedBlurFocus = where === "dialog" ? first.parentElement : null;
			await select("beta");
			assert.deepStrictEqual([highlighted(), tui.host.hasActiveSelection()], ["beta", true]);
			assert.strictEqual(tui.document.activeElement, expectedBlurFocus);
			first.focus();
			first.setSelectionRange(7, 7);

			const byField: [name: string, make: () => Promise<void> | void, selected: string][] = [
				["Shift+Left", () => send(SELECT_BACK, SELECT_BACK), "wo"],
				["a drag", () => select("one"), "one"],
				["a double click", () => doubleClick("two"), "two"],
				["setSelectionRange()", () => first.setSelectionRange(0, 7), "one two"],
			];
			for (const [name, make, selected] of byField) {
				await make();
				await tui.draw();
				assert.deepStrictEqual([highlighted(), tui.host.hasActiveSelection()], [selected, false], name);

				await select("beta");
				assert.deepStrictEqual([highlighted(), tui.host.hasActiveSelection()], ["beta", true], `the page after ${name}`);
				assert.strictEqual(first.selectionStart, first.selectionEnd, `the caret after ${name}`);
				assert.strictEqual(tui.document.activeElement, expectedBlurFocus, `the focus after ${name}`);
				first.focus();
				first.setSelectionRange(7, 7);
			}

			await select("red");
			assert.deepStrictEqual([highlighted(), tui.document.activeElement === second], ["red", true]);
			await select("one");
			assert.deepStrictEqual([highlighted(), tui.document.activeElement === first], ["one", true]);
			assert.strictEqual(second.selectionStart, second.selectionEnd);
			tui.stop();
		});
	}

	it("keeps the selection in the text while the caret moves or text is typed in a field", async () => {
		const { tui, first, send, select, highlighted } = await openPage("dialog");
		await select("beta");
		first.focus();
		await send(LEFT, "x", HOME, PASTE("y"), "\x7f");
		assert.strictEqual(first.value, "one twxo");
		assert.strictEqual(highlighted(), "beta");
		tui.stop();
	});

	it("cancels the one selection with Escape, and closes the dialog with the next one", async () => {
		const { tui, first, send, select, highlighted } = await openPage("dialog");
		const dialog = first.parentElement as Dialog;
		for (const selectOne of [() => send(SELECT_BACK), () => select("beta")]) {
			await selectOne();
			assert.notStrictEqual(highlighted(), "");
			await send("\x1b");
			assert.deepStrictEqual([highlighted(), dialog.open], ["", true]);
		}
		await send("\x1b");
		assert.strictEqual(dialog.open, false);
		tui.stop();
	});

	it("closes a popover above the dialog with Escape before it cancels the selection in the dialog", async () => {
		const { tui, first, send, select, highlighted } = await openPage("dialog");
		const dialog = first.parentElement as Dialog;
		const popover = new Popover();
		popover.append(new TextBlock("menu"));
		popover.closeOnEscape = true;
		tui.document.root.append(popover);
		for (const [name, selectOne, selected] of [
			["in the field", () => send(SELECT_BACK), "o"],
			["in the text", () => select("beta"), "beta"],
		] as const) {
			await selectOne();
			popover.show();
			await send("\x1b");
			assert.deepStrictEqual([popover.open, highlighted(), dialog.open], [false, selected, true], name);
			await send("\x1b");
			assert.deepStrictEqual([highlighted(), dialog.open], ["", true], name);
		}
		await send("\x1b");
		assert.strictEqual(dialog.open, false);
		tui.stop();
	});

	it("leaves Escape to the page, whose selections stay, outside a dialog", async () => {
		const { tui, first, send, select, highlighted } = await openPage("document");
		const popover = new Popover();
		popover.append(new TextBlock("menu"));
		popover.closeOnEscape = true;
		tui.document.root.append(popover);
		for (const [name, selectOne, selected, expectedFocus] of [
			["in the field", () => send(SELECT_BACK), "o", first],
			["in the text", () => select("beta"), "beta", null],
		] as const) {
			popover.show();
			await selectOne();
			await send("\x1b");
			assert.deepStrictEqual([highlighted(), popover.open], [selected, false], name);
			assert.strictEqual(tui.document.activeElement, expectedFocus, name);
		}
		tui.stop();
	});

	it("shows the selection of a field only while it has the focus", async () => {
		const { tui, first, second, select, highlighted } = await openPage("document");
		first.setSelectionRange(0, 3);
		second.setSelectionRange(0, 3);
		await tui.draw();
		assert.strictEqual(highlighted(), "one");

		second.focus();
		await tui.draw();
		assert.strictEqual(highlighted(), "red");

		second.blur();
		await select("beta");
		assert.strictEqual(highlighted(), "beta");
		first.setSelectionRange(0, 3);
		await tui.draw();
		assert.strictEqual(highlighted(), "beta");

		first.focus();
		await tui.draw();
		assert.deepStrictEqual([highlighted(), tui.host.hasActiveSelection()], ["one", false]);
		tui.stop();
	});

	it("fires bubbling change on Enter/blur and non-bubbling selectionchange on TuiDomScreen", async () => {
		const { tui, dialog, first, second, send } = await openDialog();
		const changes: string[] = [];
		const selectionChanges: string[] = [];
		dialog.addEventListener("change", (event) => {
			changes.push(`${event.target === first ? "first" : "second"}:${(event.target as Input | TextArea).value}`);
		});
		dialog.addEventListener("selectionchange" as never, () => {
			selectionChanges.push("bubbled");
		});
		first.addEventListener("selectionchange", () => {
			selectionChanges.push(`first:${first.selectionStart}-${first.selectionEnd}`);
		});

		await send("hi");
		assert.deepStrictEqual(changes, []);
		assert.deepStrictEqual(selectionChanges, ["first:1-1", "first:2-2"]);

		// Enter commits change on Input; subsequent blur does not fire a second change
		await send("\r");
		assert.deepStrictEqual(changes, ["first:hi"]);
		second.focus();
		assert.deepStrictEqual(changes, ["first:hi"]);

		// Enter inserts newline on TextArea without firing change; blur fires change
		await send("a\rb");
		assert.strictEqual(second.value, "a\nb");
		assert.deepStrictEqual(changes, ["first:hi"]);
		second.blur();
		assert.deepStrictEqual(changes, ["first:hi", "second:a\nb"]);
		tui.stop();
	});
});

describe("The search box on TuiDomScreen", () => {
	it("moves its caret and selects with the caret keys, and leaves the transcript where it is", async () => {
		const tui = new TestTui(40, 10);
		const lines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n");
		tui.host.setLayoutRoot(new ScrollView(new Text(lines, 0, 0), { follow: "end", primary: true }));
		await tui.start();
		tui.host.openSearch();
		const send = async (data: string): Promise<void> => {
			tui.terminal.sendInput(data);
			await tui.flush();
		};
		await send("line 3");
		const search = tui.document.activeElement;
		assert.ok(search instanceof Input);
		const screen = tui.screen();
		for (const [key, start, end, typed] of [
			["\x1b[D", 4, 4, "lineX 3"],
			["\x1b[C", 6, 6, "line 3X"],
			["\x1b[H", 0, 0, "Xline 3"],
			["\x1b[F", 6, 6, "line 3X"],
			["\x1b[1;2D", 4, 5, "lineX3"],
			["\x1b[1;2C", 5, 6, "line X"],
			["\x1b[1;2H", 0, 5, "X3"],
			["\x1b[1;2F", 5, 6, "line X"],
			["\x1b[1;5D", 0, 0, "Xline 3"],
			["\x1b[1;5C", 6, 6, "line 3X"],
			["\x1b[1;3D", 0, 0, "Xline 3"],
			["\x1b[1;3C", 6, 6, "line 3X"],
			["\x1b[1;6D", 0, 5, "X3"],
			["\x1b[1;6C", 5, 6, "line X"],
			["\x1b[1;4D", 0, 5, "X3"],
			["\x1b[1;4C", 5, 6, "line X"],
		] as const) {
			const name = JSON.stringify(key);
			search.setSelectionRange(5, 5);
			await send(key);
			assert.deepStrictEqual([search.selectionStart, search.selectionEnd], [start, end], name);
			assert.deepStrictEqual(tui.screen(), screen, name);
			await send("X");
			assert.strictEqual(search.value, typed, name);
			await send("\x1f");
			assert.strictEqual(search.value, "line 3", name);
			await tui.draw();
		}
		tui.stop();
	});
});
