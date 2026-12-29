import assert from "node:assert";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { indexedColor, rgbColor } from "../src/colors.ts";
import { CellAttr, CellBuffer, cellColor } from "../src/dom/cell-buffer.ts";
import { withAlpha } from "../src/dom/color.ts";
import { type CursorPosition, paintDocument, setTerminalColors, TuiDocument } from "../src/dom/document.ts";
import { Box, collapseSelectionSymbol, dispatchEvent, ScrollView } from "../src/dom/element.ts";
import { TuiFocusEvent, TuiKeyboardEvent, TuiPasteEvent } from "../src/dom/events.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { DocumentPointer, type PointerInput } from "../src/dom/pointer.ts";
import { TextBlock } from "../src/dom/text.ts";
import {
	handleKeySymbol,
	handlePasteSymbol,
	Input,
	TextArea,
	type TextAreaMark,
	type TextControl,
} from "../src/dom/text-control.ts";
import { describeKeyEvent, setKittyProtocolActive } from "../src/keys.ts";
import { CURSOR_MARKER } from "../src/tui.ts";

function createTestEnv(columns = 24, rows = 8, options: { showHardwareCursor?: boolean; copyOnSelect?: boolean } = {}) {
	const copied: string[] = [];
	let buffer = new CellBuffer(columns, rows);
	let cursor: CursorPosition | null = null;
	const document = new TuiDocument({
		requestRender: () => {},
		...(options.showHardwareCursor === undefined ? {} : { showHardwareCursor: () => options.showHardwareCursor! }),
		copyToClipboard: (text) => copied.push(text),
		copyOnSelect: () => options.copyOnSelect === true,
	});
	const pointer = new DocumentPointer(document);
	const resize = (nextColumns: number): void => {
		columns = nextColumns;
	};
	const render = (): string[] => {
		layoutDocument(document, columns, rows);
		buffer = new CellBuffer(columns, rows);
		cursor = paintDocument(document, buffer);
		return Array.from({ length: rows }, (_, y) => buffer.rowText(y).trimEnd());
	};
	const sendKey = (control: TextControl, sequence: string): boolean => {
		const info = describeKeyEvent(sequence);
		const event = new TuiKeyboardEvent("keydown", { ...info, sequence });
		if (!dispatchEvent(control, event, true)) return false;
		return control[handleKeySymbol](event);
	};
	const sendPaste = (control: TextControl, text: string): boolean => {
		const event = new TuiPasteEvent(text);
		if (!dispatchEvent(control, event, true)) return false;
		return control[handlePasteSymbol](event.text);
	};
	return {
		document,
		pointer,
		copied,
		resize,
		render,
		sendKey,
		sendPaste,
		buffer: () => buffer,
		cursor: () => cursor,
	};
}

type TestEnv = ReturnType<typeof createTestEnv>;

function ptr(type: PointerInput["type"], x: number, y: number, extra: Partial<PointerInput> = {}): PointerInput {
	return { type, x, y, button: type === "move" ? "none" : "left", shift: false, alt: false, ctrl: false, ...extra };
}

function randomNumbers(): (below: number) => number {
	let seed = 1;
	return (below) => {
		seed = (seed * 48271) % 2147483647;
		return seed % below;
	};
}

const RANDOM_PIECES = ["a", "b", " ", " ", "\n", "汉", "字", "，", "👍🏽", "👨‍👩‍👧", "e\u0301", "\u0301", "\t"];

function randomText(random: (below: number) => number, pieces: number): string {
	return Array.from({ length: pieces }, () => RANDOM_PIECES[random(RANDOM_PIECES.length)]).join("");
}

describe("DOM Input and TextArea", () => {
	/** Compares a control after each of many random changes with a new one that is given the same state at once. */
	function compareWithNewControl<T extends TextControl>(
		create: () => T,
		change: (control: T, random: (below: number) => number) => void,
		copyState: (from: T, to: T) => void,
	): void {
		const random = randomNumbers();
		for (let round = 0; round < 60; round++) {
			// A low control scrolls, and wraps its text one column earlier for the scroll bar.
			const height = random(2) === 0 ? 120 : 3;
			let width = 4 + random(17);
			const show = () => {
				const env = createTestEnv(width, height);
				const control = create();
				control.style.height = height;
				env.document.root.append(control);
				control.focus();
				return { env, control };
			};
			const edited = show();
			for (let step = 0; step < 20; step++) {
				for (let changes = 1 + random(2); changes > 0; changes--) change(edited.control, random);
				if (random(5) === 0) width = 4 + random(17);
				edited.env.resize(width);
				const fresh = show();
				copyState(edited.control, fresh.control);
				const { value } = edited.control;
				const caret = random(value.length + 1);
				const rangeStart = random(value.length + 1);
				const rangeEnd = rangeStart + random(value.length + 1 - rangeStart);
				const key = ["\x1b[A", "\x1b[B", "\x1b[C", "\x1b[D"][random(4)]!;
				for (const { env, control } of [edited, fresh]) {
					control.setSelectionRange(caret, caret);
					env.render();
				}
				fresh.control.scrollTop = edited.control.scrollTop;
				fresh.control.scrollLeft = edited.control.scrollLeft;
				const [seen, expected] = [edited, fresh].map(({ env, control }) => {
					const rows = env.render();
					const cursor = env.cursor();
					const rects = control.createValueRange(rangeStart, rangeEnd).getClientRects();
					env.sendKey(control, key);
					return { value: control.value, rows, cursor, rects, caretAfterKey: control.selectionStart };
				});
				assert.deepStrictEqual(seen, expected, JSON.stringify({ value, width, height, caret, key }));
			}
		}
	}

	function editAtRandom(control: TextControl, random: (below: number) => number): void {
		const { length } = control.value;
		const start = random(length + 1);
		const end = random(3) === 0 ? start + random(length + 1 - start) : start;
		control.setRangeText(randomText(random, random(6)), start, end, "end");
	}

	it("shows a text put together by random edits, undo and marks as it shows the same text set at once", () => {
		const isIn = (marks: readonly TextAreaMark[], { id, start, end }: TextAreaMark): boolean =>
			marks.some((mark) => mark.id === id && mark.start === start && mark.end === end);
		let marksCompared = 0;
		compareWithNewControl(
			() => new TextArea(),
			(area, random) => {
				const action = random(8);
				if (action === 0) area.undo();
				else if (action === 1) area.redo();
				else if (action === 2) {
					const start = random(area.value.length + 1);
					area.addMark({ start, end: start + 1 + random(12), atomic: true });
				} else editAtRandom(area, random);
			},
			(from, to) => {
				to.value = from.value;
				for (const mark of from.marks) to.addMark(mark);
				// An edit can join a character to the last one of a mark, and the same mark added now would take in both.
				for (const mark of from.marks) if (!isIn(to.marks, mark)) from.removeMark(mark);
				for (const mark of to.marks) if (!isIn(from.marks, mark)) to.removeMark(mark);
				marksCompared += to.marks.length;
			},
		);
		assert.ok(marksCompared > 0);
	});

	it("shows an Input or a password put together by random edits and undo as it shows the same text set at once", () => {
		compareWithNewControl(
			() => new Input(),
			(input, random) => {
				const action = random(8);
				if (action === 0) input.undo();
				else if (action === 1) input.redo();
				else if (action === 2) input.type = random(2) === 0 ? "password" : "text";
				else editAtRandom(input, random);
			},
			(from, to) => {
				to.type = from.type;
				to.value = from.value;
			},
		);
	});

	it("renders Input placeholder, ghostText, horizontal scroll, and password masking without CURSOR_MARKER", () => {
		const env = createTestEnv(12, 3);
		const input = new Input();
		input.placeholder = "Type here";
		env.document.root.append(input);
		input.focus();

		assert.deepStrictEqual(env.render()[0], "Type here");
		assert.deepStrictEqual(env.cursor(), { row: 0, col: 0 });
		assert.strictEqual(env.buffer().attrs[0], CellAttr.Dim);
		assert.strictEqual(env.buffer().rowText(0).includes(CURSOR_MARKER), false);

		for (const ch of "hello") env.sendKey(input, ch);
		input.ghostText = " world!";
		assert.deepStrictEqual(env.render()[0], "hello world!");
		assert.deepStrictEqual(env.cursor(), { row: 0, col: 5 });
		assert.strictEqual(env.buffer().attrs[6], CellAttr.Dim);

		input.ghostText = "";
		env.sendPaste(input, "123\r\n456\n789");
		assert.strictEqual(input.value, "hello123456789");
		env.render();
		assert.ok(input.scrollLeft > 0);
		assert.deepStrictEqual(env.cursor(), { row: 0, col: 11 });

		input.type = "password";
		input.value = "sec👍";
		assert.strictEqual(env.render()[0], "••••");
		assert.deepStrictEqual(env.cursor(), { row: 0, col: 4 });
		env.sendKey(input, "\x1b[97;9u");
		assert.deepStrictEqual([input.selectionStart, input.selectionEnd], [0, input.value.length]);
		env.sendKey(input, "\x03");
		env.sendKey(input, "\x18");
		assert.deepStrictEqual(env.copied, []);
		assert.strictEqual(input.value, "sec👍");
	});

	it("undoes and redoes with Ctrl+-, Ctrl+., Super+Z and Alt+Z in every key format, and not with Ctrl+Z", () => {
		setKittyProtocolActive(false);
		const env = createTestEnv(30, 4);
		for (const control of [new Input(), new TextArea()]) {
			env.document.root.replaceChildren(control);
			for (const [undo, redo] of [
				["\x1f", "\x1b[46;5u"],
				["\x1b[45;5u", "\x1b[27;5;46~"],
				["\x1b[122;9u", "\x1b[122;10u"],
				["\x1bz", "\x1bZ"],
				["\x1b[122;3u", "\x1b[122;4u"],
				["\x1b[27;3;122~", "\x1b[27;4;90~"],
			] as const) {
				control.value = "";
				env.sendKey(control, "a");
				env.sendKey(control, undo);
				assert.strictEqual(control.value, "", `undo with ${JSON.stringify(undo)}`);
				env.sendKey(control, redo);
				assert.strictEqual(control.value, "a", `redo with ${JSON.stringify(redo)}`);
			}
			env.sendKey(control, "\x1a");
			assert.strictEqual(control.value, "a");
		}
	});

	it("undoes one word at a time with the space before it, and redoes the same steps", () => {
		const env = createTestEnv(30, 4);
		const area = new TextArea();
		env.document.root.append(area);
		const type = (text: string) => {
			for (const ch of text) env.sendKey(area, ch);
		};
		const steps = (run: () => boolean) => {
			const values: string[] = [];
			while (run()) values.push(area.value);
			return values;
		};

		type("one two three");
		assert.deepStrictEqual(steps(() => area.undo()), ["one two", "one", ""]);
		assert.deepStrictEqual(steps(() => area.redo()), ["one", "one two", "one two three"]);

		area.value = "";
		type("a  b");
		assert.deepStrictEqual(steps(() => area.undo()), ["a ", "a", ""]);

		area.value = "";
		type("one two");
		env.sendPaste(area, " pasted text");
		type("x y");
		env.sendKey(area, "\r");
		type("z");
		env.sendKey(area, "\x7f");
		type("w");
		assert.deepStrictEqual(steps(() => area.undo()), [
			"one two pasted textx y\n",
			"one two pasted textx y\nz",
			"one two pasted textx y\n",
			"one two pasted textx y",
			"one two pasted textx",
			"one two pasted text",
			"one two",
			"one",
			"",
		]);

		area.value = "";
		type("one two");
		area.setSelectionRange(4, 7);
		type("2 three");
		assert.deepStrictEqual(steps(() => area.undo()), ["one 2", "one two", "one", ""]);
	});

	it("clears the undo history and sends no input event when value is assigned", () => {
		const env = createTestEnv(30, 4);
		const input = new Input();
		env.document.root.append(input);
		let inputEvents = 0;
		input.addEventListener("input", () => inputEvents++);
		for (const ch of "alpha beta") env.sendKey(input, ch);
		assert.strictEqual(inputEvents, 10);
		input.undo();
		assert.strictEqual(inputEvents, 11);

		input.value = "reset\nline";
		assert.strictEqual(input.value, "resetline");
		assert.strictEqual(inputEvents, 11);
		assert.strictEqual(input.undo(), false);
		assert.strictEqual(input.redo(), false);
	});

	it("preserves atomic paste marks across editing, movement, copy, and undo/redo", () => {
		const env = createTestEnv(40, 6);
		const area = new TextArea();
		env.document.root.append(area);
		area.focus();

		for (const ch of "Run ") env.sendKey(area, ch);
		const marker = "[paste #1 +3 lines]";
		area.setRangeText(marker, area.selectionStart, area.selectionEnd, "end");
		area.addMark({
			id: "p1",
			start: 4,
			end: 4 + marker.length,
			atomic: true,
			style: { color: rgbColor(255, 180, 0) },
			expandedText: "line A\nline B\nline C",
		});
		for (const ch of " now") env.sendKey(area, ch);

		assert.strictEqual(area.value, `Run ${marker} now`);
		assert.strictEqual(area.getExpandedValue(), "Run line A\nline B\nline C now");
		env.render();
		assert.strictEqual(env.buffer().fg[4], cellColor(rgbColor(255, 180, 0)));

		area.setSelectionRange(10, 10);
		assert.ok(area.selectionStart === 4 || area.selectionStart === 4 + marker.length);

		area.setSelectionRange(4 + marker.length, 4 + marker.length);
		env.sendKey(area, "\x1b[D");
		assert.strictEqual(area.selectionStart, 4);
		env.sendKey(area, "\x1b[C");
		assert.strictEqual(area.selectionStart, 4 + marker.length);

		env.sendKey(area, "\x1b[97;9u");
		assert.strictEqual(env.sendKey(area, "\x03"), true);
		assert.deepStrictEqual(env.copied.splice(0), ["Run line A\nline B\nline C now"]);

		area[collapseSelectionSymbol]();
		assert.strictEqual(env.sendKey(area, "\x03"), false);

		area.setSelectionRange(4 + marker.length, 4 + marker.length);
		env.sendKey(area, "\x7f");
		assert.strictEqual(area.value, "Run  now");
		assert.strictEqual(area.marks.length, 0);

		assert.strictEqual(area.undo(), true);
		assert.strictEqual(area.value, `Run ${marker} now`);
		assert.strictEqual(area.marks.length, 1);
		assert.strictEqual(area.getExpandedValue(), "Run line A\nline B\nline C now");

		assert.strictEqual(area.redo(), true);
		assert.strictEqual(area.value, "Run  now");
		assert.strictEqual(area.marks.length, 0);
	});

	it("supports Shift selection, cut, Emacs kill-ring yank/yank-pop, and non-atomic syntax marks", () => {
		const env = createTestEnv(30, 5);
		const area = new TextArea();
		env.document.root.append(area);
		area.focus();

		area.value = "one two three";
		const mark = area.addMark({ start: 0, end: 3, atomic: false, style: { bold: true } });
		assert.strictEqual(mark.atomic, false);
		env.render();
		assert.strictEqual((env.buffer().attrs[0]! & CellAttr.Bold) !== 0, true);

		area.setSelectionRange(4, 4);
		env.sendKey(area, "\x1b[1;4C");
		assert.strictEqual(area.value.slice(area.selectionStart, area.selectionEnd), "two");
		env.sendKey(area, "\x18");
		assert.deepStrictEqual(env.copied.splice(0), ["two"]);
		assert.strictEqual(area.value, "one  three");

		area.value = "alpha beta gamma";
		env.sendKey(area, "\x17");
		area.setSelectionRange(6, 6);
		env.sendKey(area, "\x17");
		area.setSelectionRange(area.value.length, area.value.length);
		env.sendKey(area, "\x19");
		assert.strictEqual(area.value, "beta alpha ");
		env.sendKey(area, "\x1by");
		assert.strictEqual(area.value, "beta gamma");
		assert.strictEqual(area.removeMark(mark.id), false);
		assert.strictEqual(area.removeMark(area.addMark({ start: 0, end: 4 })), true);
		assert.strictEqual(area.marks.length, 0);
	});

	it("keeps an Input at scrollTop 0, and its text on the screen", () => {
		const env = createTestEnv(10, 3);
		const input = new Input();
		input.value = "abc";
		env.document.root.append(input);
		env.render();
		input.scrollTop = 2;
		assert.strictEqual(input.scrollTop, 0);
		assert.strictEqual(env.render()[0], "abc");
		assert.strictEqual(input.scrollTop, 0);
	});

	it("scrolls an Input sideways as far as its text goes, and a TextArea not at all", () => {
		const env = createTestEnv(6, 4);
		const input = new Input();
		const area = new TextArea();
		env.document.root.append(input, area);
		const lefts: [value: string, scrollLeft: number, shown: string][] = [
			["abc", 0, "abc"],
			["abcdefgh", 3, "defgh"],
			["你好世界", 4, "世界"],
		];
		for (const [value, scrollLeft, shown] of lefts) {
			input.value = value;
			env.render();
			input.scrollLeft = 100;
			assert.strictEqual(env.render()[0], shown);
			assert.strictEqual(input.scrollLeft, scrollLeft);
			input.scrollLeft = -5;
			assert.strictEqual(input.scrollLeft, 0);
		}

		area.value = "abc";
		env.render();
		area.scrollLeft = 2;
		assert.strictEqual(area.scrollLeft, 0);
		assert.strictEqual(env.render()[1], "abc");
	});

	it("draws the selected text inverse and keeps the colors under it", () => {
		const env = createTestEnv(10, 2);
		const area = new TextArea();
		const color = rgbColor(255, 180, 0);
		area.style.color = color;
		area.value = "ab\ncd";
		env.document.root.append(area);
		area.focus();
		area.setSelectionRange(1, 4);
		env.render();
		const { attrs, fg, width } = env.buffer();
		const inverse = [0, 1, 2, width, width + 1].map((cell) => (attrs[cell]! & CellAttr.Inverse) !== 0);
		assert.deepStrictEqual(inverse, [false, true, true, true, false]);
		assert.deepStrictEqual([fg[1], fg[width]], [cellColor(color), cellColor(color)]);
	});

	it("scrolls TextArea with wheel, chains overscroll, and hides off-screen caret", () => {
		const env = createTestEnv(16, 6, { copyOnSelect: true });
		const outer = new ScrollView();
		outer.style.height = 6;
		const area = new TextArea();
		area.style.height = 3;
		area.value = Array.from({ length: 8 }, (_, i) => `row-${i} word`).join("\n");
		outer.append(
			area,
			...Array.from({ length: 8 }, (_, i) => new TextBlock(`below ${i}`)),
		);
		env.document.scrollingElement = outer;
		env.document.root.append(outer);
		area.focus();
		env.render();

		let scrollEvents = 0;
		area.addEventListener("scroll", () => scrollEvents++);

		assert.strictEqual(area.scrollTop, 5);
		assert.deepStrictEqual(env.cursor(), { row: 2, col: 10 });

		env.pointer.handle(ptr("wheel", 2, 1, { button: "none", wheelDelta: -4 }), false);
		env.render();
		assert.strictEqual(area.scrollTop, 1);
		assert.strictEqual(scrollEvents, 1);
		assert.strictEqual(env.cursor(), null);

		env.pointer.handle(ptr("wheel", 2, 1, { button: "none", wheelDelta: -5 }), false);
		assert.strictEqual(area.scrollTop, 0);
		assert.strictEqual(outer.scrollTop, 0);
		env.pointer.handle(ptr("wheel", 2, 1, { button: "none", wheelDelta: -2 }), false);
		assert.strictEqual(outer.scrollTop, 0);
		env.pointer.handle(ptr("wheel", 2, 1, { button: "none", wheelDelta: 5 }), false);
		assert.strictEqual(area.scrollTop, 5);
		env.pointer.handle(ptr("wheel", 2, 1, { button: "none", wheelDelta: 2 }), false);
		assert.strictEqual(outer.scrollTop, 2);

		outer.scrollTop = 0;
		area.scrollTop = 0;
		env.render();

		env.pointer.handle(ptr("press", 6, 0), false);
		env.pointer.handle(ptr("release", 6, 0), false);
		env.pointer.handle(ptr("press", 6, 0), false);
		env.pointer.handle(ptr("release", 6, 0), false);
		assert.strictEqual(area.value.slice(area.selectionStart, area.selectionEnd), "word");
		assert.deepStrictEqual(env.copied.splice(0), ["word"]);
	});

	it("keeps TextArea right-edge caret visible with and without right padding and scrolls Input onto straddling CJK graphemes", () => {
		const env = createTestEnv(10, 4, { showHardwareCursor: false });
		const unpadded = new TextArea();
		env.document.root.append(unpadded);
		unpadded.focus();
		for (const ch of "012345678") env.sendKey(unpadded, ch);
		env.render();
		assert.deepStrictEqual(env.cursor(), { row: 0, col: 9 });
		assert.strictEqual((env.buffer().attrs[9]! & CellAttr.Inverse) !== 0, true);

		env.sendKey(unpadded, "9");
		env.render();
		assert.deepStrictEqual(env.cursor(), { row: 1, col: 1 });
		assert.strictEqual((env.buffer().attrs[10 + 1]! & CellAttr.Inverse) !== 0, true);

		const paddedEnv = createTestEnv(12, 4, { showHardwareCursor: false });
		const padded = new TextArea();
		Object.assign(padded.style, { paddingLeft: 1, paddingRight: 1 });
		paddedEnv.document.root.append(padded);
		padded.focus();
		for (const ch of "0123456789") paddedEnv.sendKey(padded, ch);
		paddedEnv.render();
		assert.deepStrictEqual(paddedEnv.cursor(), { row: 0, col: 11 });
		assert.strictEqual((paddedEnv.buffer().attrs[11]! & CellAttr.Inverse) !== 0, true);

		const cjkEnv = createTestEnv(9, 2, { showHardwareCursor: false });
		const cjkInput = new Input();
		cjkEnv.document.root.append(cjkInput);
		cjkInput.focus();
		for (const ch of "你好世界呀") cjkEnv.sendKey(cjkInput, ch);
		cjkInput.setSelectionRange(0, 0);
		cjkEnv.render();
		assert.strictEqual(cjkInput.scrollLeft, 0);
		for (let i = 0; i < 4; i++) cjkEnv.sendKey(cjkInput, "\x1b[C");
		const row = cjkEnv.render()[0]!;
		assert.ok(row.includes("呀"));
		assert.deepStrictEqual(cjkEnv.cursor(), { row: 0, col: 6 });

		cjkInput.value = "a\x1bb\x07c";
		assert.strictEqual(cjkInput.value, "abc");
		cjkInput.setSelectionRange(Number.NaN, Number.NaN);
		assert.strictEqual(cjkInput.selectionStart, 3);
		unpadded.scrollTop = Number.NaN;
		assert.strictEqual(unpadded.scrollTop, 0);
		assert.strictEqual(Object.isFrozen(unpadded.marks), true);
	});

	it("bases forward word navigation on cursor offset after atomic marks and reveals caret after scrollbar reflow", () => {
		const env = createTestEnv(40, 4, { showHardwareCursor: false });
		const marked = new TextArea();
		marked.value = "[P] one two three";
		marked.addMark({ start: 0, end: 3, atomic: true });
		env.document.root.append(marked);
		marked.focus();
		marked.setSelectionRange(7, 7);
		env.sendKey(marked, "\x1b[1;5C");
		assert.strictEqual(marked.selectionStart, 11);
		assert.strictEqual(marked.selectionEnd, 11);
		marked.setSelectionRange(7, 7);
		env.sendKey(marked, "\x1bd");
		assert.strictEqual(marked.value, "[P] one three");

		const reflowEnv = createTestEnv(4, 10, { showHardwareCursor: false });
		const reflow = new TextArea();
		reflowEnv.document.root.append(reflow);
		reflow.focus();
		reflow.value = "a".repeat(30);
		reflowEnv.render();
		assert.notStrictEqual(reflowEnv.cursor(), null);

		reflowEnv.sendKey(reflow, "b");
		reflowEnv.render();
		assert.ok(reflow.scrollTop >= 6, `expected scrollTop >= 6 after scrollbar reflow, got ${reflow.scrollTop}`);
		assert.notStrictEqual(reflowEnv.cursor(), null);

		reflow.scrollTop = 2;
		reflowEnv.render();
		assert.strictEqual(reflow.scrollTop, 2);

		const resizeInput = new Input();
		resizeInput.style.width = 10;
		const inputEnv = createTestEnv(12, 2, { showHardwareCursor: false });
		inputEnv.document.root.append(resizeInput);
		resizeInput.focus();
		for (const ch of "abcdef") inputEnv.sendKey(resizeInput, ch);
		inputEnv.render();
		assert.strictEqual(resizeInput.scrollLeft, 0);
		assert.deepStrictEqual(inputEnv.cursor(), { row: 0, col: 6 });

		resizeInput.style.width = 4;
		inputEnv.render();
		assert.ok(resizeInput.scrollLeft > 0, `expected Input scrollLeft > 0 after shrinking width, got ${resizeInput.scrollLeft}`);
		assert.notStrictEqual(inputEnv.cursor(), null);

		const killYankArea = new TextArea();
		killYankArea.value = "lead [paste #1 +12 lines] tail";
		killYankArea.addMark({ start: 5, end: 25, atomic: true, expandedText: "FULL_PASTE_BODY" });
		env.document.root.append(killYankArea);
		killYankArea.focus();
		killYankArea.setSelectionRange(killYankArea.value.length, killYankArea.value.length);
		env.sendKey(killYankArea, "\x15");
		assert.strictEqual(killYankArea.value, "");
		assert.strictEqual(killYankArea.marks.length, 0);
		env.sendKey(killYankArea, "\x19");
		assert.strictEqual(killYankArea.value, "lead [paste #1 +12 lines] tail");
		assert.strictEqual(killYankArea.getExpandedValue(), "lead FULL_PASTE_BODY tail");
	});
});

describe("The caret of an Input or TextArea when the control changes its size", () => {
	const TEXT =
		"The quick brown fox jumps over the lazy dog and keeps running along the river bank until the night comes down on the valley and all is quiet";

	/** What is drawn on the caret's row before the caret, or null while the caret is off the screen. */
	function beforeCaret(env: TestEnv): string | null {
		const cursor = env.cursor();
		return cursor && env.buffer().rowText(cursor.row).slice(0, cursor.col);
	}

	it("stays on the screen while a TextArea gets narrower, wider, lower and higher", () => {
		for (const style of [{}, { paddingRight: 1 }] as const) {
			const env = createTestEnv(60, 20);
			const area = new TextArea();
			Object.assign(area.style, style);
			env.document.root.append(area);
			area.focus();
			for (const text of ["quiet", "until"]) {
				const caret = TEXT.indexOf(text) + text.length;
				area.value = TEXT;
				area.setSelectionRange(caret, caret);
				for (const [columns, maxHeight] of [
					[60, 4],
					[30, 4],
					[12, 4],
					[12, 2],
					[12, 6],
					[24, 6],
					[24, 1],
					[100, 4],
				] as const) {
					env.resize(columns);
					area.style.maxHeight = maxHeight;
					env.render();
					const shown = beforeCaret(env);
					assert.ok(shown?.endsWith(text), `${JSON.stringify(style)}, ${columns} by ${maxHeight}: ${shown}`);
				}
			}
		}
	});

	it("stays on the screen while an Input gets narrower and wider", () => {
		const env = createTestEnv(60, 2);
		const input = new Input();
		input.value = TEXT;
		env.document.root.append(input);
		input.focus();
		const caret = TEXT.indexOf("until") + 5;
		input.setSelectionRange(caret, caret);
		for (const columns of [60, 20, 6, 40, 200, 8]) {
			env.resize(columns);
			env.render();
			assert.ok(beforeCaret(env)?.endsWith("until"), `${columns}: ${beforeCaret(env)}`);
		}
	});

	it("comes back with the rows of a TextArea that had none for a while", () => {
		const env = createTestEnv(20, 8);
		const area = new TextArea();
		Object.assign(area.style, { height: 4, borderStyle: "solid" });
		area.value = "1\n2\n3\n4\n5\n6";
		env.document.root.append(area);
		area.focus();
		env.render();
		area.style.height = 2;
		env.render();
		assert.strictEqual(env.cursor(), null);
		area.style.height = 5;
		const rows = env.render().slice(1, 4);
		assert.deepStrictEqual(
			rows.map((row) => row[1]),
			["4", "5", "6"],
		);
		assert.deepStrictEqual(env.cursor(), { row: 3, col: 2 });
	});

	it("stays off the screen where the user scrolled away from it", () => {
		const env = createTestEnv(40, 20);
		const area = new TextArea();
		area.style.maxHeight = 6;
		area.value = Array.from({ length: 30 }, (_, i) => `row ${i} of the draft`).join("\n");
		env.document.root.append(area);
		area.focus();
		env.render();
		env.pointer.handle(ptr("wheel", 1, 1, { button: "none", wheelDelta: -20 }), false);
		assert.ok(env.render()[0]!.startsWith("row 4 "));
		for (const [columns, maxHeight] of [
			[30, 6],
			[60, 6],
			[60, 3],
			[60, 8],
		] as const) {
			env.resize(columns);
			area.style.maxHeight = maxHeight;
			assert.ok(env.render()[0]!.startsWith("row 4 "), `${columns} by ${maxHeight}`);
			assert.strictEqual(env.cursor(), null);
		}

		const input = new Input();
		input.value = TEXT;
		env.document.root.replaceChildren(input);
		input.focus();
		env.render();
		input.scrollLeft = 4;
		assert.ok(env.render()[0]!.startsWith("quick"));
		env.resize(30);
		assert.ok(env.render()[0]!.startsWith("quick"));
	});
});

describe("The caret of an Input or TextArea in a ScrollView that is lower than the control needs", () => {
	/** A form with a title, a TextArea as high as its text, an Input and a hint, in a view of `height` rows. */
	function createForm(env: TestEnv, height: number) {
		const view = new ScrollView();
		view.style.height = height;
		const area = new TextArea();
		const input = new Input();
		const hint = new Box();
		hint.style.height = 3;
		const title = new TextBlock("title");
		title.style.minHeight = 2;
		view.append(title, area, input, hint);
		env.document.root.append(view);
		return { view, title, area, input };
	}

	it("comes into view with focus(), and stays there while the text and the caret change", () => {
		const env = createTestEnv(24, 8);
		const { view, area, input } = createForm(env, 3);
		area.focus();
		env.render();
		assert.strictEqual(view.scrollTop, 0);
		for (const key of "one\ntwo\nthree\nfour") {
			env.sendKey(area, key);
			env.render();
			assert.notStrictEqual(env.cursor(), null, `after ${JSON.stringify(key)}`);
		}
		assert.strictEqual(view.scrollTop, 3);
		for (let i = 0; i < 3; i++) env.sendKey(area, "\x1b[A");
		assert.strictEqual(view.scrollTop, 2);
		input.focus();
		assert.strictEqual(view.scrollTop, 4);
		env.render();
		assert.deepStrictEqual(env.cursor(), { row: 2, col: 0 });
	});

	it("stays where a new layout takes it out of view, until the user types", () => {
		const env = createTestEnv(24, 12);
		const { view, title, area, input } = createForm(env, 4);
		area.value = "one two";
		env.render();
		let scrollEvents = 0;
		view.addEventListener("scroll", () => scrollEvents++);
		const typing: [string, (control: TextControl) => unknown][] = [
			["a character", (control) => env.sendKey(control, "x")],
			["a paste", (control) => env.sendPaste(control, "y")],
			["Backspace", (control) => env.sendKey(control, "\x7f")],
			["Left", (control) => env.sendKey(control, "\x1b[D")],
		];
		for (const control of [area, input]) {
			for (const [name, type] of typing) {
				title.style.minHeight = 2;
				view.scrollTop = 0;
				control.focus();
				env.render();
				env.render();
				assert.notStrictEqual(env.cursor(), null);
				scrollEvents = 0;
				title.style.minHeight = 8;
				env.render();
				assert.deepStrictEqual([env.cursor(), view.scrollTop, scrollEvents], [null, 0, 0]);
				type(control);
				env.render();
				assert.notStrictEqual(env.cursor(), null, `after ${name}`);
			}
		}
	});

	it("comes into view with the first layout that has room after focus()", () => {
		const env = createTestEnv(24, 8);
		const { view, area } = createForm(env, 0);
		area.value = "a line that wraps where it is narrower\nand one more";
		area.focus();
		env.render();
		env.render();
		assert.strictEqual(env.cursor(), null);
		view.style.height = 1;
		env.render();
		assert.notStrictEqual(env.cursor(), null);
	});

	it("stays out of view where the user scrolled away from it, until the text or the caret changes", () => {
		const env = createTestEnv(24, 8);
		const { view, area } = createForm(env, 3);
		area.value = "1\n2\n3\n4\n5\n6";
		area.focus();
		env.render();
		const scrollAway = (): void => {
			env.pointer.handle(ptr("wheel", 1, 1, { button: "none", wheelDelta: -20 }), false);
			env.render();
			assert.strictEqual(env.cursor(), null);
		};
		scrollAway();
		view.style.height = 4;
		env.render();
		assert.strictEqual(view.scrollTop, 0);

		for (const change of [
			() => env.sendKey(area, "x"),
			() => env.sendKey(area, "\x1b[D"),
			() => (area.value = "1\n2\n3\n4\n5\n6"),
		]) {
			change();
			env.render();
			assert.notStrictEqual(env.cursor(), null);
			scrollAway();
		}
	});
});

describe("Editing a long text in an Input or TextArea", () => {
	it("shows the caret after every kind of edit, to a user who had scrolled away from it", () => {
		const edits: [string, (env: TestEnv, area: TextArea) => unknown][] = [
			["a character", (env, area) => env.sendKey(area, "x")],
			["a newline", (env, area) => env.sendKey(area, "\n")],
			["a paste", (env, area) => env.sendPaste(area, "one\ntwo")],
			["Backspace", (env, area) => env.sendKey(area, "\x7f")],
			["Ctrl+W", (env, area) => env.sendKey(area, "\x17")],
			["Ctrl+Y", (env, area) => env.sendKey(area, "\x19")],
			["Ctrl+-", (env, area) => env.sendKey(area, "\x1f")],
			["undo()", (_, area) => area.undo()],
			["setRangeText()", (_, area) => area.setRangeText("x")],
			["another value", (_, area) => (area.value = `${area.value}!`)],
			["the same value", (_, area) => (area.value = `${area.value}`)],
		];
		for (const [name, edit] of edits) {
			const env = createTestEnv(20, 4);
			const area = new TextArea();
			area.style.height = 4;
			area.value = Array.from({ length: 30 }, (_, i) => `row ${i}`).join("\n");
			env.document.root.append(area);
			area.focus();
			env.sendKey(area, "\x17");
			env.render();
			env.pointer.handle(ptr("wheel", 1, 1, { button: "none", wheelDelta: -20 }), false);
			env.render();
			assert.strictEqual(env.cursor(), null);
			edit(env, area);
			env.render();
			assert.notStrictEqual(env.cursor(), null, `after ${name}`);
		}
	});

	it("sends one scroll event when a frame scrolled a TextArea to its caret, after the frame", () => {
		const { document, render, resize, sendKey } = createTestEnv(20, 4);
		const area = new TextArea();
		area.style.height = 3;
		document.root.append(area);
		area.focus();
		render();
		const tops: number[] = [];
		area.addEventListener("scroll", () => {
			tops.push(area.scrollTop);
			assert.strictEqual(area.createValueRange(area.selectionEnd, area.selectionEnd).getBoundingClientRect().y, 2);
		});

		for (const key of "a\nb\nc") sendKey(area, key);
		render();
		assert.deepStrictEqual(tops, []);
		for (const key of "\nd\ne") sendKey(area, key);
		layoutDocument(document, 20, 4);
		assert.deepStrictEqual(tops, []);
		paintDocument(document, new CellBuffer(20, 4));
		assert.deepStrictEqual(tops, [2]);
		render();
		assert.deepStrictEqual(tops, [2]);

		area.value = "one two three four five six seven eight nine ten";
		render();
		assert.deepStrictEqual(tops, [2, 0]);
		resize(8);
		render();
		assert.ok(area.scrollTop > 0);
		assert.deepStrictEqual(tops, [2, 0, area.scrollTop]);
	});

	it("scrolls to the caret right away when a key or code moves it", () => {
		const env = createTestEnv(20, 4);
		const area = new TextArea();
		area.style.height = 3;
		area.value = "1\n2\n3\n4\n5\n6";
		env.document.root.append(area);
		area.focus();
		env.render();
		const tops: number[] = [];
		area.addEventListener("scroll", () => tops.push(area.scrollTop));
		assert.strictEqual(area.scrollTop, 3);
		for (let i = 0; i < 4; i++) env.sendKey(area, "\x1b[A");
		assert.strictEqual(area.scrollTop, 1);
		area.setSelectionRange(0, 0);
		assert.strictEqual(area.scrollTop, 0);
		assert.deepStrictEqual(tops, [2, 1, 0]);
	});

	it("waits for the frame after an edit, which tells how many rows fit, to scroll to a caret placed since", () => {
		const env = createTestEnv(20, 6);
		const area = new TextArea();
		area.style.maxHeight = 5;
		env.document.root.append(area);
		area.focus();
		env.render();
		const tops: number[] = [];
		area.addEventListener("scroll", () => tops.push(area.scrollTop));
		area.setRangeText("0\n1\n2\n3", 0, 0, "end");
		area.setSelectionRange(7, 7);
		assert.strictEqual(area.scrollTop, 0);
		assert.deepStrictEqual(env.render().slice(0, 4), ["0", "1", "2", "3"]);
		assert.deepStrictEqual(tops, []);
	});

	it("sends a scroll event when a layout that shows more rows scrolls it back", () => {
		const env = createTestEnv(20, 12);
		const area = new TextArea();
		area.style.height = 3;
		area.value = Array.from({ length: 10 }, (_, line) => `line ${line}`).join("\n");
		env.document.root.append(area);
		area.setSelectionRange(0, 0);
		env.render();
		area.scrollTop = 7;
		env.render();
		const tops: number[] = [];
		area.addEventListener("scroll", () => tops.push(area.scrollTop));
		area.style.height = 8;
		assert.strictEqual(env.render()[0]!.slice(0, area.clientWidth).trimEnd(), "line 2");
		assert.deepStrictEqual(tops, [2]);
	});

	it("cuts a text typed key by key in one frame into characters once, and then only the line of a key", (t) => {
		const line = "const value = compute(input, options); // keep it short\n";
		const text = line.repeat(Math.ceil(10_000 / line.length)).slice(0, 10_000);
		const env = createTestEnv(100, 30);
		const area = new TextArea();
		area.style.maxHeight = 9;
		env.document.root.append(area);
		area.focus();
		env.render();

		let cut = 0;
		const { segment } = Intl.Segmenter.prototype;
		t.mock.method(Intl.Segmenter.prototype, "segment", function (this: Intl.Segmenter, input: string) {
			cut += input.length;
			return segment.call(this, input);
		});
		for (const key of text) env.sendKey(area, key);
		env.render();
		assert.strictEqual(area.value, text);
		assert.ok(cut <= 4 * text.length, `${cut} characters cut for ${text.length} keys`);

		cut = 0;
		env.sendKey(area, "x");
		env.render();
		assert.ok(cut <= 4 * line.length, `${cut} characters cut for one key`);
	});
});

describe("The background of an Input or TextArea", () => {
	it("is the same color under the text, a mark, a placeholder and the padding, a translucent one included", () => {
		for (const [backgroundColor, shown] of [
			[withAlpha(rgbColor(200, 0, 0), 0.5), rgbColor(100, 0, 0)],
			[indexedColor(4), indexedColor(4)],
		] as const) {
			const filled = new TextArea();
			filled.value = "ab cd";
			filled.addMark({ start: 0, end: 2, style: { bold: true } });
			const empty = new Input();
			empty.placeholder = "ab";
			const document = new TuiDocument({ requestRender: () => {} });
			for (const control of [filled, empty]) {
				Object.assign(control.style, { backgroundColor, width: 8, height: 3, paddingTop: 1, paddingLeft: 1 });
				document.root.append(control);
			}
			filled.focus();
			setTerminalColors(document, { background: { r: 0, g: 0, b: 0 } });
			layoutDocument(document, 8, 6);
			const buffer = new CellBuffer(8, 6);
			paintDocument(document, buffer);
			assert.deepStrictEqual(new Set(buffer.bg), new Set([cellColor(shown)]));
		}
	});
});

describe("The ghostText of an Input or TextArea", () => {
	const HINT = "[status|pause|resume] | <objective>";

	it("ends in … where it does not fit after the caret, and shows whole where it does", () => {
		for (const [columns, value, ghost, row] of [
			[41, "/goal ", HINT, `/goal ${HINT}`],
			[40, "/goal ", HINT, "/goal [status|pause|resume] | <objectiv…"],
			[20, "/goal ", HINT, "/goal [status|pause…"],
			[8, "/goal ", HINT, "/goal […"],
			[7, "/goal ", HINT, "/goal …"],
			[14, "/goal ", "目标说明", "/goal 目标说明"],
			[13, "/goal ", "目标说明", "/goal 目标说…"],
			[12, "/goal ", "目标说明", "/goal 目标…"],
			[20, "/goal ", "one\ntwo", "/goal one"],
			[35, "", HINT, HINT],
			[34, "", HINT, "[status|pause|resume] | <objectiv…"],
			[8, "", "目标说明", "目标说明"],
			[7, "", "目标说明", "目标说…"],
			[6, "", "目标说明", "目标…"],
			[1, "", "目标说明", "…"],
		] as const) {
			for (const control of [new Input(), new TextArea()]) {
				const env = createTestEnv(columns, 3);
				control.style.height = control instanceof TextArea ? 3 : 1;
				env.document.root.append(control);
				control.value = value;
				control.ghostText = ghost;
				control.focus();
				const where = `${control.constructor.name} ${JSON.stringify(value)} at ${columns}`;
				assert.deepStrictEqual(env.render(), [row, "", ""], where);
				assert.deepStrictEqual(env.cursor(), { row: 0, col: value.length }, where);
			}
		}
	});

	it("leaves a placeholder that does not fit wrapped or cut off as it was", () => {
		const env = createTestEnv(10, 3);
		const area = new TextArea();
		const input = new Input();
		area.placeholder = input.placeholder = "Ask me about anything";
		env.document.root.append(area);
		assert.deepStrictEqual(env.render(), ["Ask me", "about", "anything"]);
		env.document.root.replaceChildren(input);
		assert.deepStrictEqual(env.render(), ["Ask me abo", "", ""]);
	});
});

describe("Keys of an Input or TextArea", () => {
	it("deletes with Shift+Backspace and Shift+Delete as without Shift, in every key format", () => {
		const env = createTestEnv(30, 4);
		for (const control of [new Input(), new TextArea()]) {
			env.document.root.replaceChildren(control);
			for (const [key, value, caret] of [
				["\x1b[127;2u", "abdef", 2],
				["\x1b[27;2;127~", "abdef", 2],
				["\x1b[3;2~", "abcef", 3],
				["\x1b[3$", "abcef", 3],
			] as const) {
				control.value = "abcdef";
				control.setSelectionRange(3, 3);
				assert.strictEqual(env.sendKey(control, key), true, JSON.stringify(key));
				assert.deepStrictEqual([control.value, control.selectionStart], [value, caret], JSON.stringify(key));
				control.setSelectionRange(1, 4);
				env.sendKey(control, key);
				assert.strictEqual(control.value, value.slice(0, 1) + value.slice(4), `${JSON.stringify(key)} on a selection`);
				control.undo();
				assert.strictEqual(control.value, value);
			}
		}
	});

	it("puts no tab in the text for the Tab key, and keeps the tabs of a paste", () => {
		const env = createTestEnv(30, 4);
		for (const control of [new Input(), new TextArea()]) {
			env.document.root.replaceChildren(control);
			control.value = "ab";
			let inputs = 0;
			control.addEventListener("input", () => inputs++);
			for (const key of ["\t", "\x1b[9u", "\x1b[Z"]) assert.strictEqual(env.sendKey(control, key), false);
			assert.deepStrictEqual([control.value, inputs], ["ab", 0]);
			env.sendPaste(control, "\tc\td");
			assert.deepStrictEqual([control.value, inputs], ["ab\tc\td", 1]);
		}
	});

	it("adds a newline in a TextArea for the sequences some terminals are set up to send for Shift+Enter", () => {
		const env = createTestEnv(30, 4);
		for (const kitty of [false, true]) {
			setKittyProtocolActive(kitty);
			for (const key of ["\x1b\r", "\x1b[13;2~"]) {
				const area = new TextArea();
				const input = new Input();
				env.document.root.replaceChildren(area, input);
				area.value = input.value = "ab";
				area.setSelectionRange(1, 1);
				assert.strictEqual(env.sendKey(area, key), true);
				assert.deepStrictEqual([area.value, area.selectionStart], ["a\nb", 2], JSON.stringify(key));
				assert.strictEqual(env.sendKey(input, key), false);
				assert.strictEqual(input.value, "ab");
			}
		}
		setKittyProtocolActive(false);
	});
});

describe("TextControl.createValueRange", () => {
	const EMPTY = { x: 0, y: 0, width: 0, height: 0 };

	/** A control whose text starts at column 3, row 2, with room for `width` columns of text and the caret after them. */
	function mount<T extends TextControl>(control: T, value: string, width: number, height: number) {
		const env = createTestEnv(40, 12, { showHardwareCursor: false });
		Object.assign(env.document.root.style, { paddingLeft: 2, paddingTop: 1, alignItems: "start" });
		Object.assign(control.style, { width: width + 2, height: height + 2, borderStyle: "solid" });
		control.value = value;
		env.document.root.append(control);
		control.focus();
		env.render();
		return env;
	}

	/** Where the text cursor is, as a box without width. */
	const drawnCaret = (env: ReturnType<typeof createTestEnv>) => {
		env.render();
		const cursor = env.cursor();
		assert.ok(cursor);
		return { x: cursor.col, y: cursor.row, width: 0, height: 1 };
	};

	it("gives one rect for text on one row, and one for each row where it wraps or has a newline", () => {
		const area = new TextArea();
		mount(area, "hello world again\nend", 13, 4);

		const word = area.createValueRange(1, 4);
		assert.deepStrictEqual(word.getClientRects(), [{ x: 4, y: 2, width: 3, height: 1 }]);
		assert.deepStrictEqual(word.getBoundingClientRect(), { x: 4, y: 2, width: 3, height: 1 });

		const wrapped = area.createValueRange(6, 20);
		assert.deepStrictEqual(wrapped.getClientRects(), [
			{ x: 9, y: 2, width: 6, height: 1 },
			{ x: 3, y: 3, width: 5, height: 1 },
			{ x: 3, y: 4, width: 2, height: 1 },
		]);
		assert.deepStrictEqual(wrapped.getBoundingClientRect(), { x: 3, y: 2, width: 12, height: 3 });
	});

	it("counts both columns of a wide character, and a password as the characters it shows", () => {
		const input = new Input();
		mount(input, "a汉字b", 20, 1);
		const range = input.createValueRange(1, 3);
		assert.deepStrictEqual(range.getClientRects(), [{ x: 4, y: 2, width: 4, height: 1 }]);
		input.type = "password";
		assert.deepStrictEqual(range.getClientRects(), [{ x: 4, y: 2, width: 2, height: 1 }]);
	});

	it("gives an empty range no rects, and the caret as its box", () => {
		const area = new TextArea();
		const env = mount(area, "abc", 13, 2);
		const range = area.createValueRange(2, 2);
		assert.deepStrictEqual(range.getClientRects(), []);
		assert.deepStrictEqual(range.getBoundingClientRect(), { x: 5, y: 2, width: 0, height: 1 });

		area.value = "";
		assert.deepStrictEqual(area.createValueRange(0, 0).getBoundingClientRect(), { x: 3, y: 2, width: 0, height: 1 });
		assert.deepStrictEqual(area.createValueRange(0, 0).getBoundingClientRect(), drawnCaret(env));
	});

	it("puts a range over just a newline where the newline is, without width", () => {
		const area = new TextArea();
		mount(area, "abc\n\ndef", 13, 3);
		const range = area.createValueRange(3, 4);
		assert.deepStrictEqual(range.getClientRects(), []);
		assert.deepStrictEqual(range.getBoundingClientRect(), { x: 6, y: 2, width: 0, height: 1 });
		assert.deepStrictEqual(area.createValueRange(2, 6).getClientRects(), [
			{ x: 5, y: 2, width: 1, height: 1 },
			{ x: 3, y: 4, width: 1, height: 1 },
		]);
	});

	it("still says where text is that scrolled out of the control, up, down, left and right", () => {
		const area = new TextArea();
		const env = mount(area, "r0\nr1\nr2\nr3\nr4\nr5", 10, 2);
		area.scrollTop = 2;
		env.render();
		assert.strictEqual(area.scrollTop, 2);
		assert.deepStrictEqual(area.createValueRange(0, 2).getClientRects(), [{ x: 3, y: 0, width: 2, height: 1 }]);
		assert.deepStrictEqual(area.createValueRange(16, 16).getBoundingClientRect(), { x: 4, y: 5, width: 0, height: 1 });

		const input = new Input();
		const inputEnv = mount(input, "0123456789abcdefghij", 8, 1);
		input.scrollLeft = 5;
		inputEnv.render();
		assert.strictEqual(input.scrollLeft, 5);
		assert.deepStrictEqual(input.createValueRange(0, 20).getClientRects(), [{ x: -2, y: 2, width: 20, height: 1 }]);
		assert.deepStrictEqual(input.createValueRange(2, 4).getClientRects(), [{ x: 0, y: 2, width: 2, height: 1 }]);
		assert.deepStrictEqual(input.createValueRange(20, 20).getBoundingClientRect(), {
			x: 18,
			y: 2,
			width: 0,
			height: 1,
		});
	});

	it("has no rects and a box of zeros while the control is hidden, not laid out, or not in a document", () => {
		const area = new TextArea();
		area.value = "abc";
		const range = area.createValueRange(1, 3);
		const caret = area.createValueRange(1, 1);
		const assertNowhere = () => {
			for (const each of [range, caret]) {
				assert.deepStrictEqual(each.getClientRects(), []);
				assert.deepStrictEqual(each.getBoundingClientRect(), EMPTY);
			}
		};
		assertNowhere();
		const env = createTestEnv(20, 3);
		env.document.root.append(area);
		assertNowhere();
		env.render();
		assert.deepStrictEqual(range.getClientRects(), [{ x: 1, y: 0, width: 2, height: 1 }]);
		area.hidden = true;
		assertNowhere();
		area.hidden = false;
		area.remove();
		assertNowhere();
	});

	it("makes a range that ends before its start empty, drops fractions, and clamps offsets into the value", () => {
		const area = new TextArea();
		mount(area, "abcdef", 13, 1);
		const reversed = area.createValueRange(4, 1);
		assert.deepStrictEqual(reversed.getClientRects(), []);
		assert.deepStrictEqual(reversed.getBoundingClientRect(), { x: 7, y: 2, width: 0, height: 1 });
		assert.deepStrictEqual(area.createValueRange(1.9, 3.9).getClientRects(), [{ x: 4, y: 2, width: 2, height: 1 }]);
		assert.deepStrictEqual(area.createValueRange(-0.5, 6.5).getClientRects(), [{ x: 3, y: 2, width: 6, height: 1 }]);
		assert.deepStrictEqual(area.createValueRange(-1, 2).getClientRects(), [{ x: 3, y: 2, width: 2, height: 1 }]);
		assert.deepStrictEqual(area.createValueRange(0, 7).getClientRects(), [{ x: 3, y: 2, width: 6, height: 1 }]);
		assert.deepStrictEqual(area.createValueRange(-Infinity, Infinity).getClientRects(), [
			{ x: 3, y: 2, width: 6, height: 1 },
		]);
		assert.deepStrictEqual(area.createValueRange(Number.NaN, 3).getClientRects(), [{ x: 3, y: 2, width: 3, height: 1 }]);
		assert.deepStrictEqual(area.createValueRange(7, 7).getClientRects(), []);
		assert.deepStrictEqual(area.createValueRange(7, 7).getBoundingClientRect(), { x: 9, y: 2, width: 0, height: 1 });
		assert.deepStrictEqual(area.createValueRange(5, -1).getClientRects(), []);
		assert.deepStrictEqual(area.createValueRange(5, -1).getBoundingClientRect(), { x: 8, y: 2, width: 0, height: 1 });
	});

	it("puts an empty range on the cell the caret is drawn on, where a line wraps and after a last newline", () => {
		for (const [value, offset, expected] of [
			["hello world again", 12, { x: 3, y: 3 }],
			["abc\n", 4, { x: 3, y: 3 }],
			["0123456789abc", 13, { x: 16, y: 2 }],
		] as const) {
			const area = new TextArea();
			const env = mount(area, value, 14, 3);
			area.setSelectionRange(offset, offset);
			const box = area.createValueRange(offset, offset).getBoundingClientRect();
			assert.deepStrictEqual(box, { ...expected, width: 0, height: 1 });
			assert.deepStrictEqual(box, drawnCaret(env));
		}

		const narrow = new TextArea();
		const env = createTestEnv(1, 3);
		narrow.value = "a";
		env.document.root.append(narrow);
		narrow.focus();
		assert.deepStrictEqual(drawnCaret(env), { x: 0, y: 0, width: 0, height: 1 });
		assert.deepStrictEqual(narrow.createValueRange(1, 1).getBoundingClientRect(), drawnCaret(env));
	});

	it("keeps its offsets when the text changes, and reads the new text and layout", () => {
		const area = new TextArea();
		const env = mount(area, "hello world", 20, 3);
		const world = area.createValueRange(6, 11);
		assert.deepStrictEqual(world.getClientRects(), [{ x: 9, y: 2, width: 5, height: 1 }]);
		area.setRangeText(">>\n", 0, 0);
		assert.deepStrictEqual(world.getClientRects(), [{ x: 6, y: 3, width: 5, height: 1 }]);
		area.value = "abcdefgh";
		assert.deepStrictEqual(world.getClientRects(), [{ x: 9, y: 2, width: 2, height: 1 }]);
		env.document.root.style.paddingLeft = 6;
		env.render();
		assert.deepStrictEqual(world.getClientRects(), [{ x: 13, y: 2, width: 2, height: 1 }]);
	});
});

describe("Selecting in an Input or TextArea with the mouse", () => {
	beforeEach(() => mock.timers.enable({ apis: ["Date"] }));
	afterEach(() => mock.timers.reset());

	type Cell = readonly [x: number, y: number];

	function mount<T extends TextControl>(control: T, value: string, width: number, height: number) {
		const env = createTestEnv(30, 6, { copyOnSelect: true });
		Object.assign(control.style, { width, height });
		control.value = value;
		env.document.root.append(control);
		control.focus();
		env.render();
		const send = (type: PointerInput["type"], [x, y]: Cell, extra?: Partial<PointerInput>) => {
			env.pointer.handle(ptr(type, x, y, extra), false);
			env.render();
		};
		const click = (cell: Cell, extra?: Partial<PointerInput>) => {
			send("press", cell, extra);
			send("release", cell, extra);
		};
		return {
			env,
			send,
			click,
			selected: () => control.value.slice(control.selectionStart, control.selectionEnd),
			drag: (from: Cell, ...to: Cell[]) => {
				send("press", from);
				for (const cell of to) send("drag", cell);
				send("release", to.at(-1) ?? from);
				return control.value.slice(control.selectionStart, control.selectionEnd);
			},
		};
	}

	/** Waits so long that the next press is not a double click. */
	const pause = () => mock.timers.tick(1000);

	it("takes the character under the press and the one under the pointer, both ways", () => {
		for (const control of [new Input(), new TextArea()]) {
			const box = mount(control, "hello world", 20, 1);
			assert.strictEqual(box.drag([0, 0], [4, 0]), "hello");
			assert.deepStrictEqual(box.env.copied.splice(0), ["hello"]);
			pause();
			assert.strictEqual(box.drag([4, 0], [0, 0]), "hello");
			pause();
			assert.strictEqual(box.drag([2, 0], [3, 0]), "ll");
			pause();
			assert.strictEqual(box.drag([3, 0], [2, 0]), "ll");
			pause();
			assert.strictEqual(box.drag([4, 0], [8, 0], [1, 0]), "ello");
		}
	});

	it("takes a wide character from either of its cells", () => {
		const area = new TextArea();
		const box = mount(area, "a你好世界b", 20, 1);
		for (const [from, to, text] of [
			[3, 5, "好世"],
			[4, 6, "好世"],
			[6, 3, "好世"],
			[5, 4, "好世"],
			[3, 4, "好"],
			[4, 3, "好"],
			[0, 2, "a你"],
			[9, 8, "界b"],
		] as const) {
			assert.strictEqual(box.drag([from, 0], [to, 0]), text, `${from} to ${to}`);
			pause();
		}
	});

	it("takes an atomic mark as a whole", () => {
		const area = new TextArea();
		const box = mount(area, "ab [paste] cd", 20, 1);
		area.addMark({ start: 3, end: 10, atomic: true, expandedText: "line 1\nline 2" });
		box.env.render();
		for (const [from, to, text] of [
			[1, 3, "b [paste]"],
			[1, 9, "b [paste]"],
			[12, 9, "[paste] cd"],
			[4, 11, "[paste] c"],
			[8, 0, "ab [paste]"],
		] as const) {
			assert.strictEqual(box.drag([from, 0], [to, 0]), text, `${from} to ${to}`);
			pause();
		}
		box.env.copied.length = 0;
		box.drag([1, 0], [5, 0]);
		assert.deepStrictEqual(box.env.copied, ["b line 1\nline 2"]);
	});

	it("does not wrap a line inside an atomic mark that starts on the line before", () => {
		const area = new TextArea();
		const { env } = mount(area, "x\nab cdefg", 7, 5);
		assert.deepStrictEqual(env.render().slice(0, 3), ["x", "ab", "cdefg"]);
		area.addMark({ start: 0, end: 7, atomic: true });
		assert.deepStrictEqual(env.render().slice(0, 3), ["x", "ab cde", "fg"]);
	});

	it("takes the whole of an atomic mark that wraps from the blank beside any of its rows", () => {
		const mark = "[video #1 2026-12-21-recording-of-login.mov]";
		const area = new TextArea();
		const box = mount(area, `see ${mark} please`, 30, 5);
		area.addMark({ start: 4, end: 4 + mark.length, atomic: true });
		assert.deepStrictEqual(box.env.render().slice(0, 4), ["see", "[video #1", "2026-12-21-recording-of-login", ".mov] please"]);
		const first: Cell = [29, 1];
		const middle: Cell = [29, 2];
		for (const [from, to, text] of [
			[first, [1, 0], `ee ${mark}`],
			[[1, 0], first, `ee ${mark}`],
			[middle, [1, 0], `ee ${mark}`],
			[[1, 0], middle, `ee ${mark}`],
			[first, [7, 3], `${mark} pl`],
			[first, middle, mark],
		] as const) {
			assert.strictEqual(box.drag(from, to), text, `${from} to ${to}`);
			pause();
		}
		for (const [cell, caret] of [
			[first, 4],
			[middle, 4 + mark.length],
		] as const) {
			box.click(cell);
			assert.deepStrictEqual([area.selectionStart, area.selectionEnd], [caret, caret], `a click at ${cell}`);
			pause();
			area.setSelectionRange(0, 0);
			box.click(cell, { shift: true });
			assert.strictEqual(box.selected(), `see ${mark}`, `Shift+click at ${cell}`);
			pause();
		}
	});

	it("goes on from the new caret when the text changes while the button is held", () => {
		const changes: [string, (control: TextControl, env: TestEnv) => unknown, string, [number, number]][] = [
			["value", (control) => (control.value = ""), "", [0, 0]],
			["a shorter value", (control) => (control.value = "ab"), "ab", [1, 2]],
			["Ctrl+U", (control, env) => env.sendKey(control, "\x15"), "here", [0, 2]],
			["a character", (control, env) => env.sendKey(control, "x"), "some long text xhere", [1, 16]],
			["a paste", (control, env) => env.sendPaste(control, "yz"), "some long text yzhere", [1, 17]],
			["undo()", (control) => control.undo(), "some long text her", [1, 18]],
			["setRangeText()", (control) => control.setRangeText("", 2, 15, "end"), "sohere", [1, 2]],
		];
		for (const [name, change, value, selection] of changes) {
			for (const control of [new Input(), new TextArea()]) {
				const where = `${control.constructor.name}, ${name}`;
				const box = mount(control, "some long text her", 24, 1);
				box.env.sendKey(control, "e");
				pause();
				box.send("press", [15, 0]);
				change(control, box.env);
				box.env.render();
				box.send("drag", [1, 0]);
				assert.strictEqual(control.value, value, where);
				assert.deepStrictEqual([control.selectionStart, control.selectionEnd], selection, where);
				box.send("release", [1, 0]);
			}
		}
	});

	it("only moves the caret for a press without a drag, and for a drag that comes back to the pressed cell", () => {
		const area = new TextArea();
		const box = mount(area, "a你好 end", 20, 2);
		for (const [column, caret] of [
			[0, 0],
			[1, 1],
			[2, 2],
			[3, 2],
			[4, 3],
			[5, 3],
			[15, 7],
		] as const) {
			box.click([column, 0]);
			assert.deepStrictEqual([area.selectionStart, area.selectionEnd], [caret, caret], `click at ${column}`);
			pause();
			assert.strictEqual(box.drag([column, 0], [column, 0]), "");
			assert.strictEqual(area.selectionStart, caret);
			pause();
			assert.strictEqual(box.drag([column, 0], [column === 0 ? 8 : 0, 0], [column, 0]), "");
			assert.strictEqual(area.selectionStart, caret);
			pause();
		}
	});

	it("selects to the end of the row when dragged past it, without the newline", () => {
		const area = new TextArea();
		const box = mount(area, "abc\ndef ghi jkl\n\nmn", 9, 6);
		assert.deepStrictEqual(box.env.render(), ["abc", "def ghi", "jkl", "", "mn", ""]);
		assert.strictEqual(box.drag([1, 0], [8, 0]), "bc");
		pause();
		assert.strictEqual(box.drag([1, 0], [25, 0]), "bc");
		pause();
		assert.strictEqual(box.drag([4, 1], [8, 1]), "ghi ");
		pause();
		assert.strictEqual(box.drag([1, 0], [0, 1]), "bc\nd");
		pause();
		assert.strictEqual(box.drag([8, 0], [1, 0]), "bc");
		pause();
		assert.strictEqual(box.drag([1, 1], [8, 0]), "\nde");
		pause();
		assert.strictEqual(box.drag([2, 2], [5, 3]), "l\n");
	});

	it("extends the selection with Shift+click over the clicked character", () => {
		const area = new TextArea();
		const box = mount(area, "hello 你好 world", 24, 1);
		for (const [caret, column, text] of [
			[0, 4, "hello"],
			[5, 1, "ello"],
			[4, 9, "o 你好"],
			[4, 8, "o 你好"],
			[13, 9, "好 worl"],
			[3, 3, "l"],
			[11, 23, "rld"],
		] as const) {
			area.setSelectionRange(caret, caret);
			box.click([column, 0], { shift: true });
			assert.strictEqual(box.selected(), text, `${caret} to ${column}`);
			pause();
		}

		area.setSelectionRange(2, 2);
		box.send("press", [4, 0], { shift: true });
		box.send("drag", [4, 0]);
		assert.strictEqual(box.selected(), "llo");
		box.send("drag", [0, 0]);
		assert.strictEqual(box.selected(), "he");
		box.send("release", [0, 0]);
	});

	it("selects the word under a double click and goes on by words, from either cell of a wide character", () => {
		const area = new TextArea();
		const box = mount(area, "one two three\n你好 世界 end", 24, 2);
		const doubleClick = (cell: Cell, ...to: Cell[]) => {
			box.click(cell);
			return box.drag(cell, ...to);
		};
		assert.strictEqual(doubleClick([5, 0]), "two");
		pause();
		assert.strictEqual(doubleClick([5, 0], [9, 0]), "two three");
		pause();
		assert.strictEqual(doubleClick([5, 0], [1, 0]), "one two");
		pause();
		for (const column of [0, 1, 2, 3]) {
			assert.strictEqual(doubleClick([column, 1]), "你好", `cell ${column}`);
			pause();
		}
		assert.strictEqual(doubleClick([1, 1], [8, 1]), "你好 世界");
		pause();
		assert.strictEqual(doubleClick([6, 1], [3, 1]), "你好 世界");
		pause();

		box.click([5, 0]);
		box.click([5, 0]);
		assert.strictEqual(box.drag([5, 0]), "one two three");
		pause();
		box.click([5, 0]);
		box.click([5, 0]);
		assert.strictEqual(box.drag([5, 0], [2, 1]), area.value);
	});

	it("counts a press after a drag as the first click again", () => {
		const area = new TextArea();
		const box = mount(area, "hello world", 20, 1);
		assert.strictEqual(box.drag([1, 0], [8, 0]), "ello wor");
		mock.timers.tick(300);
		box.click([1, 0]);
		assert.deepStrictEqual([area.selectionStart, area.selectionEnd], [1, 1]);
		mock.timers.tick(100);
		box.click([1, 0]);
		assert.strictEqual(box.selected(), "hello");
	});

	it("selects an atomic mark with a double click on any of its cells", () => {
		const area = new TextArea();
		const box = mount(area, "ab [paste] cd", 20, 1);
		area.addMark({ start: 3, end: 10, atomic: true });
		box.env.render();
		for (const column of [3, 6, 9]) {
			box.click([column, 0]);
			assert.strictEqual(box.drag([column, 0]), "[paste]", `cell ${column}`);
			pause();
		}
	});

	it("keeps the text of a scrolled Input still under the pointer, and scrolls it when dragged beside it", () => {
		const input = new Input();
		const box = mount(input, "0123456789abcdefghij", 10, 1);
		input.scrollLeft = 5;
		assert.strictEqual(box.env.render()[0], "56789abcde");
		box.send("press", [2, 0]);
		for (let i = 0; i < 3; i++) box.send("drag", [9, 0]);
		assert.strictEqual(box.env.render()[0], "56789abcde");
		assert.strictEqual(box.selected(), "789abcde");
		box.send("drag", [12, 0]);
		assert.strictEqual(box.selected(), "789abcdefgh");
		assert.ok(input.scrollLeft > 5);
		box.send("release", [12, 0]);
		pause();

		input.scrollLeft = 5;
		box.env.render();
		input.setSelectionRange(7, 7);
		box.send("press", [9, 0], { shift: true });
		box.send("drag", [9, 0]);
		assert.strictEqual(box.env.render()[0], "56789abcde");
		assert.strictEqual(box.selected(), "789abcde");
	});
});

describe("Up, Down and clicks in the wrapped text of a TextArea", () => {
	const UP = "\x1b[A";
	const DOWN = "\x1b[B";
	const PAGE_UP = "\x1b[5~";
	const PAGE_DOWN = "\x1b[6~";

	beforeEach(() => mock.timers.enable({ apis: ["Date"] }));
	afterEach(() => mock.timers.reset());

	/** A TextArea whose text gets one column less than `width`; each pair of brackets in `value` is an atomic mark. */
	function mount(value: string, height = 9, width = 20) {
		const env = createTestEnv(width, 9);
		const area = new TextArea();
		area.style.height = height;
		area.value = value;
		for (const { index, 0: text } of value.matchAll(/\[.*?\]/g)) {
			area.addMark({ start: index, end: index + text.length, atomic: true });
		}
		env.document.root.append(area);
		area.focus();
		env.render();
		return {
			env,
			area,
			/** The caret offsets from `from` on, while the key still moves the caret, and at most 9 of them. */
			press: (key: string, from: number) => {
				area.setSelectionRange(from, from);
				const offsets = [from];
				while (offsets.length < 9) {
					env.sendKey(area, key);
					env.render();
					if (area.selectionStart === offsets.at(-1)) break;
					offsets.push(area.selectionStart);
				}
				return offsets;
			},
			/** The caret offset after a click, and the row it is drawn on. */
			click: (x: number, y: number) => {
				env.pointer.handle(ptr("press", x, y), false);
				env.pointer.handle(ptr("release", x, y), false);
				env.render();
				mock.timers.tick(1000);
				return { offset: area.selectionStart, row: env.cursor()?.row };
			},
		};
	}

	const TWO_ROWS = "top row of text!\nxx [0123456789012345678901234] tail\nbottom row of txt";
	const THREE_ROWS = "top row of text!\nxx [01234567890123456789012345678901234567890123456] tail\nbottom row of txt";
	const OWN_LINE = "top row of text!\n[0123456789012345678901234]\nbottom row of txt";
	const WHOLE_TEXT = "[0123456789012345678901234]";
	const TO_ROW_END = `[${"0".repeat(36)}]tail`;

	it("goes on over a mark that wraps with every Up and Down, and comes back to the column it left", () => {
		assert.deepStrictEqual(mount(TWO_ROWS).env.render().slice(0, 5), [
			"top row of text!",
			"xx",
			"[012345678901234567",
			"8901234] tail",
			"bottom row of txt",
		]);
		for (const [value, key, trail] of [
			[TWO_ROWS, DOWN, [0, 17, 20, 47, 53, 70]],
			[TWO_ROWS, DOWN, [4, 19, 20, 47, 57, 70]],
			[TWO_ROWS, DOWN, [9, 19, 20, 48, 62, 70]],
			[TWO_ROWS, DOWN, [15, 19, 20, 52, 68, 70]],
			[TWO_ROWS, UP, [53, 47, 20, 17, 0]],
			[TWO_ROWS, UP, [57, 47, 20, 19, 4, 0]],
			[TWO_ROWS, UP, [68, 52, 20, 19, 15, 0]],
			[THREE_ROWS, DOWN, [0, 17, 20, 69, 75, 92]],
			[THREE_ROWS, DOWN, [15, 19, 20, 69, 90, 92]],
			[THREE_ROWS, UP, [75, 69, 20, 17, 0]],
			[THREE_ROWS, UP, [90, 73, 20, 19, 15, 0]],
			[OWN_LINE, DOWN, [0, 17, 44, 45, 62]],
			[OWN_LINE, DOWN, [15, 17, 44, 60, 62]],
			[OWN_LINE, UP, [45, 44, 17, 0]],
			[OWN_LINE, UP, [60, 44, 17, 15, 0]],
			[WHOLE_TEXT, DOWN, [0, 27]],
			[WHOLE_TEXT, UP, [27, 0]],
			[TO_ROW_END, DOWN, [0, 38, 42]],
			[TO_ROW_END, UP, [42, 0]],
			[TO_ROW_END, UP, [38, 0]],
		] as const) {
			assert.deepStrictEqual(mount(value).press(key, trail[0]), trail, `${JSON.stringify(key)} in ${value}`);
		}
	});

	it("goes on over a mark that wraps with PageUp and PageDown, and selects over it with Shift", () => {
		assert.deepStrictEqual(mount(THREE_ROWS, 3).press(PAGE_DOWN, 17), [17, 69, 75, 92]);
		assert.deepStrictEqual(mount(THREE_ROWS, 3).press(PAGE_UP, 90), [90, 20, 15, 0]);

		const { env, area } = mount(TWO_ROWS);
		const selected = (key: string) => {
			env.sendKey(area, key);
			return [area.selectionStart, area.selectionEnd];
		};
		area.setSelectionRange(17, 17);
		assert.deepStrictEqual(selected("\x1b[1;2B"), [17, 20]);
		assert.deepStrictEqual(selected("\x1b[1;2B"), [17, 47]);
		area.setSelectionRange(52, 52);
		assert.deepStrictEqual(selected("\x1b[1;2A"), [20, 52]);
		assert.deepStrictEqual(selected("\x1b[1;2A"), [19, 52]);
	});

	it("puts the caret on the clicked row, at the end of the mark that is there", () => {
		for (const [value, rows] of [
			[TWO_ROWS, { 2: 20, 3: 47 }],
			[THREE_ROWS, { 2: 20, 4: 69 }],
			[OWN_LINE, { 1: 17, 2: 44 }],
			[WHOLE_TEXT, { 0: 0, 1: 27 }],
		] as const) {
			const box = mount(value);
			for (const [row, offset] of Object.entries(rows)) {
				for (const x of [0, 3, 7]) {
					assert.deepStrictEqual(box.click(x, Number(row)), { offset, row: Number(row) }, `(${x}, ${row}) in ${value}`);
				}
			}
		}
		const box = mount(THREE_ROWS);
		assert.strictEqual(box.click(18, 2).offset, 20);
		assert.strictEqual(box.click(19, 2).offset, 20);
		assert.strictEqual(box.click(13, 4).offset, 71);
		assert.strictEqual(box.click(1, 3).offset, 20, "the near end of the mark on a row without either");
		assert.strictEqual(box.click(17, 3).offset, 69);
		assert.strictEqual(box.click(19, 3).offset, 69);
	});

	it("takes the whole mark into a drag over any of its rows", () => {
		const { env, area } = mount(THREE_ROWS);
		for (const y of [2, 3, 4]) {
			for (const x of [1, 9]) {
				env.pointer.handle(ptr("press", 1, 0), false);
				env.pointer.handle(ptr("drag", x, y), false);
				env.pointer.handle(ptr("release", x, y), false);
				assert.deepStrictEqual([area.selectionStart, area.selectionEnd], [1, 69], `to (${x}, ${y})`);
				mock.timers.tick(1000);
			}
		}
	});

	it("stays on the row it comes to where that row ends in a wide character or an atomic mark", () => {
		const WIDE = "你好世界xyzabcde";
		const MARK = "abc[123]defghijk";
		assert.deepStrictEqual(mount(WIDE, 9, 9).env.render().slice(0, 3), ["你好世界", "xyzabcde", ""]);
		assert.deepStrictEqual(mount(MARK, 9, 9).env.render().slice(0, 3), ["abc[123]", "defghijk", ""]);
		for (const [value, key, trail] of [
			[WIDE, UP, [11, 3, 0]],
			[WIDE, UP, [12, 3, 0]],
			[WIDE, DOWN, [3, 10, 12]],
			[MARK, UP, [15, 3, 0]],
			[MARK, UP, [14, 3, 0]],
			[MARK, DOWN, [3, 11, 16]],
			["abcdefgh你好世界xyz", DOWN, [7, 11, 15]],
			["abcdefghabc[123]xyz", DOWN, [7, 11, 19]],
			["👍👍👍👍xyzabcde", UP, [15, 6, 0]],
		] as const) {
			assert.deepStrictEqual(mount(value, 9, 9).press(key, trail[0]), trail, `${JSON.stringify(key)} in ${value}`);
		}
		assert.deepStrictEqual(mount(`${WIDE}xyzabcde`, 3, 9).press(PAGE_UP, 19), [19, 3, 0]);
		assert.deepStrictEqual(mount(`${MARK}xyzabcde`, 3, 9).press(PAGE_UP, 23), [23, 3, 0]);

		for (const value of [WIDE, MARK]) {
			const { env, area, click } = mount(value, 9, 9);
			for (const x of [6, 7, 8]) assert.deepStrictEqual(click(x, 0), { offset: 3, row: 0 }, `(${x}, 0) in ${value}`);
			const column7 = value.length - 1;
			area.setSelectionRange(column7, column7);
			env.sendKey(area, UP);
			env.sendKey(area, DOWN);
			assert.strictEqual(area.selectionStart, column7);
		}
	});

	it("gets on in the direction of the key, and puts the caret on the clicked row, anywhere in random text", () => {
		const random = randomNumbers();
		const text = () => randomText(random, random(30));
		const mark = () => `[${"0".repeat(random(3) === 0 ? 20 + random(40) : random(8))}]`;
		for (let round = 0; round < 150; round++) {
			const value = Array.from({ length: 1 + random(3) }, () => text() + mark()).join("") + text();
			const width = 4 + random(17);
			const { env, area, click } = mount(value, 4, width);
			const rowOf = (offset: number) =>
				area.createValueRange(offset, offset).getBoundingClientRect().y + area.scrollTop;
			const place = (offset: number) => {
				area.setSelectionRange(offset, offset);
				return area.selectionStart;
			};
			const rowsWithCaret = new Set(Array.from({ length: value.length + 1 }, (_, offset) => rowOf(place(offset))));
			for (let step = 0; step < 30; step++) {
				const before = random(4) === 0 ? place(random(value.length + 1)) : area.selectionStart;
				const key = [UP, DOWN, PAGE_UP, PAGE_DOWN][random(4)]!;
				env.sendKey(area, key);
				const after = area.selectionStart;
				const moved = key === UP || key === PAGE_UP ? after < before || before === 0 : after > before || before === value.length;
				assert.ok(moved, `${JSON.stringify(key)} went from ${before} to ${after} in ${JSON.stringify(value)}`);

				env.render();
				const [x, y] = [random(Math.max(1, area.clientWidth)), random(4)];
				const row = Math.min(area.scrollHeight - 1, area.scrollTop + y);
				const { offset } = click(x, y);
				// A row in the middle of a mark that wraps has no place for the caret.
				if (rowsWithCaret.has(row)) {
					assert.strictEqual(rowOf(offset), row, `a click at (${x}, row ${row}) in ${JSON.stringify(value)}`);
				}
			}
		}
	});
});

describe("TextControl geometry invariants, selectionchange, and change", () => {
	it("reserves a 1-column gutter once a TextArea overflows, satisfies scroll >= client, and refreshes dirty layout on read", () => {
		const env = createTestEnv(12, 6);
		const area = new TextArea();
		area.style.height = 4;
		area.value = "short";
		assert.deepStrictEqual([area.clientWidth, area.clientHeight, area.scrollWidth, area.scrollHeight], [0, 0, 0, 0]);

		env.document.root.append(area);
		env.render();
		assert.deepStrictEqual([area.clientWidth, area.clientHeight, area.scrollWidth, area.scrollHeight], [12, 4, 12, 4]);

		area.value = "1\n2\n3\n4\n5\n6";
		assert.strictEqual(area.clientWidth, 11);
		assert.strictEqual(area.clientHeight, 4);
		assert.strictEqual(area.scrollWidth, 11);
		assert.strictEqual(area.scrollHeight, 6);

		area.hidden = true;
		assert.deepStrictEqual([area.clientWidth, area.clientHeight, area.scrollWidth, area.scrollHeight], [0, 0, 0, 0]);
		area.hidden = false;
		area.remove();
		assert.deepStrictEqual([area.clientWidth, area.clientHeight, area.scrollWidth, area.scrollHeight], [0, 0, 0, 0]);

		const input = new Input();
		env.document.root.append(input);
		env.render();
		input.value = "hi";
		assert.deepStrictEqual([input.clientWidth, input.scrollWidth, input.clientHeight, input.scrollHeight], [12, 12, 1, 1]);
		input.value = "0123456789abcdefghij";
		assert.deepStrictEqual([input.clientWidth, input.scrollWidth], [12, 20]);
	});

	it("dispatches bubbling selectionchange on Input and TextArea only when the caret or an end of the selection moves", () => {
		const env = createTestEnv(30, 5);
		const parent = new Box();
		const input = new Input();
		parent.append(input);
		env.document.root.append(parent);
		input.focus();
		env.render();

		const events: Array<{ start: number; end: number; bubbles: boolean }> = [];
		let bubbled = 0;
		parent.addEventListener("selectionchange" as never, () => bubbled++);
		input.addEventListener("selectionchange", (event) => {
			events.push({
				start: input.selectionStart,
				end: input.selectionEnd,
				bubbles: event.bubbles,
			});
		});

		input.value = "hello";
		assert.deepStrictEqual(events, [{ start: 5, end: 5, bubbles: true }]);

		input.value = "world";
		assert.strictEqual(events.length, 1);

		env.sendKey(input, "\x1b[C");
		assert.strictEqual(events.length, 1);

		env.sendKey(input, "\x1b[D");
		assert.deepStrictEqual(events.at(-1), { start: 4, end: 4, bubbles: true });

		input.setSelectionRange(0, 5);
		assert.deepStrictEqual(events.at(-1), { start: 0, end: 5, bubbles: true });

		input.setSelectionRange(0, 5);
		assert.strictEqual(events.length, 3);

		input.setRangeText("!", 5, 5, "end");
		assert.deepStrictEqual(events.at(-1), { start: 6, end: 6, bubbles: true });

		const order: string[] = [];
		input.addEventListener("input", () => order.push("input"), { once: true });
		input.addEventListener("selectionchange", () => order.push("selectionchange"), { once: true });
		env.sendKey(input, "?");
		assert.deepStrictEqual(order, ["input", "selectionchange"]);

		env.render();
		const beforeClick = events.length;
		env.pointer.handle(ptr("press", 2, 0), false);
		assert.strictEqual(events.length, beforeClick + 1);
		assert.deepStrictEqual(events.at(-1), { start: 2, end: 2, bubbles: true });
		env.pointer.handle(ptr("drag", 2, 0), false);
		assert.strictEqual(events.length, beforeClick + 1);
		env.pointer.handle(ptr("drag", 4, 0), false);
		assert.strictEqual(events.length, beforeClick + 2);
		assert.deepStrictEqual(events.at(-1), { start: 2, end: 5, bubbles: true });
		env.pointer.handle(ptr("release", 4, 0), false);

		assert.strictEqual(bubbled, events.length);
		const area = new TextArea();
		parent.append(area);
		area.value = "x";
		assert.strictEqual(bubbled, events.length + 1);
	});

	it("dispatches bubbling change on blur (and Enter in Input) only when the user edited the value to another one", () => {
		const env = createTestEnv(30, 6);
		const form = new Box();
		const input = new Input();
		const area = new TextArea();
		form.append(input, area);
		env.document.root.append(form);
		env.render();

		const changes: Array<{ target: string; value: string; bubbles: boolean }> = [];
		form.addEventListener("change", (event) => {
			changes.push({
				target: event.target === input ? "input" : "area",
				value: (event.target as TextControl).value,
				bubbles: event.bubbles,
			});
		});

		input.value = "init";
		input.focus();
		input.blur();
		assert.deepStrictEqual(changes, []);

		input.focus();
		env.sendKey(input, "!");
		env.sendKey(input, "\x7f");
		input.blur();
		assert.deepStrictEqual(changes, []);

		input.focus();
		env.sendKey(input, "!");
		assert.strictEqual(env.sendKey(input, "\r"), true);
		assert.deepStrictEqual(changes, [{ target: "input", value: "init!", bubbles: true }]);
		assert.strictEqual(env.sendKey(input, "\r"), false);
		assert.strictEqual(changes.length, 1);
		input.blur();
		assert.strictEqual(changes.length, 1);

		input.focus();
		env.sendKey(input, "?");
		input.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
		assert.strictEqual(env.sendKey(input, "\r"), false);
		assert.strictEqual(changes.length, 1);
		input.blur();
		assert.deepStrictEqual(changes, [
			{ target: "input", value: "init!", bubbles: true },
			{ target: "input", value: "init!?", bubbles: true },
		]);

		input.focus();
		env.sendKey(input, "x");
		input.value = "programmatic";
		input.blur();
		assert.deepStrictEqual(changes.splice(0).at(-1), { target: "input", value: "programmatic", bubbles: true });

		area.focus();
		env.sendKey(area, "a");
		env.sendKey(area, "\r");
		env.sendKey(area, "b");
		assert.strictEqual(area.value, "a\nb");
		assert.deepStrictEqual(changes, []);
		area.blur();
		assert.deepStrictEqual(changes, [{ target: "area", value: "a\nb", bubbles: true }]);
	});

	it("sends change right before blur, whoever stops the blur event, and none for a blur event that code sends", () => {
		const env = createTestEnv(30, 6);
		const input = new Input();
		const other = new Input();
		env.document.root.append(input, other);
		env.render();
		const seen: string[] = [];
		for (const type of ["input", "change", "blur", "focusout"] as const) {
			input.addEventListener(type, () => seen.push(type));
		}

		input.focus();
		env.sendKey(input, "a");
		other.focus();
		assert.deepStrictEqual(seen.splice(0), ["input", "change", "blur", "focusout"]);

		input.focus();
		env.document.root.addEventListener("blur", (event) => event.stopPropagation(), { capture: true, once: true });
		env.sendKey(input, "b");
		input.blur();
		assert.deepStrictEqual(seen.splice(0), ["input", "change", "focusout"]);

		input.focus();
		env.sendKey(input, "c");
		input.dispatchEvent(new TuiFocusEvent("blur"));
		input.dispatchEvent(new TuiFocusEvent("focus"));
		assert.deepStrictEqual(seen.splice(0), ["input", "blur"]);
		input.hidden = true;
		assert.deepStrictEqual(seen.splice(0), ["change", "blur", "focusout"]);
	});

	it("sends change for what the user edited and not for what code set, as Chrome does", () => {
		type Step = (control: TextControl, env: TestEnv) => void;
		const press = (...keys: string[]): Step => (control, env) => {
			for (const key of keys) env.sendKey(control, key);
		};
		const assign = (value: string): Step => (control) => {
			control.value = value;
		};
		const insert: Step = (control) => control.setRangeText("Z", 0, 0, "end");
		const paste: Step = (control, env) => void env.sendPaste(control, "pasted");
		const undo: Step = (control) => void control.undo();
		const cases: readonly (readonly [steps: readonly Step[], changes: number])[] = [
			[[insert], 0],
			[[assign("x")], 0],
			[[press("a"), insert], 1],
			[[insert, press("a")], 1],
			[[insert, press("a", "\x7f")], 0],
			[[press("a"), assign("x")], 1],
			[[press("a"), assign("")], 0],
			[[press("a"), undo], 0],
			[[paste], 1],
		];
		for (const make of [() => new Input(), () => new TextArea()]) {
			for (const [index, [steps, expected]] of cases.entries()) {
				const env = createTestEnv(30, 6);
				const control = make();
				env.document.root.append(control);
				env.render();
				let changes = 0;
				control.addEventListener("change", () => changes++);
				control.focus();
				for (const step of steps) step(control, env);
				control.blur();
				assert.strictEqual(changes, expected, `case ${index}`);
				control.focus();
				control.blur();
				assert.strictEqual(changes, expected, `case ${index}, once the focus comes back`);
			}
		}
	});

	it("sends no change for an edit from before the field left the document, once it is back and has the focus", () => {
		const env = createTestEnv(30, 6);
		const input = new Input();
		env.document.root.append(input);
		env.render();
		let changes = 0;
		input.addEventListener("change", () => changes++);
		input.focus();
		env.sendKey(input, "a");
		input.remove();
		input.value = "new";
		env.document.root.append(input);
		input.focus();
		input.blur();
		assert.strictEqual(changes, 0);
		input.focus();
		env.sendKey(input, "b");
		input.blur();
		assert.strictEqual(changes, 1);
	});

	it("sends change for the user's edit when an input listener sets the value to another text", () => {
		const env = createTestEnv(30, 6);
		const input = new Input();
		env.document.root.append(input);
		env.render();
		const changed: string[] = [];
		input.addEventListener("input", () => {
			input.value = input.value.toUpperCase();
		});
		input.addEventListener("change", () => changed.push(input.value));
		input.focus();
		env.sendKey(input, "a");
		input.blur();
		assert.deepStrictEqual(changed, ["A"]);
	});
});
