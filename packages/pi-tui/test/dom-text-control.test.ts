import assert from "node:assert";
import { describe, it } from "node:test";
import { rgbColor } from "../src/colors.ts";
import { CellAttr, CellBuffer, cellColor } from "../src/dom/cell-buffer.ts";
import { type CursorPosition, paintDocument, TuiDocument } from "../src/dom/document.ts";
import { dispatchEvent, ScrollView } from "../src/dom/element.ts";
import { TuiKeyboardEvent, TuiPasteEvent } from "../src/dom/events.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { DocumentPointer, type PointerInput } from "../src/dom/pointer.ts";
import { TextBlock } from "../src/dom/text.ts";
import {
	collapseSelectionSymbol,
	handleKeySymbol,
	handlePasteSymbol,
	Input,
	TextArea,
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
		render,
		sendKey,
		sendPaste,
		buffer: () => buffer,
		cursor: () => cursor,
	};
}

function ptr(type: PointerInput["type"], x: number, y: number, extra: Partial<PointerInput> = {}): PointerInput {
	return { type, x, y, button: type === "move" ? "none" : "left", shift: false, alt: false, ctrl: false, ...extra };
}

describe("DOM Input and TextArea", () => {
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

	it("supports word-coalesced undo/redo, symmetry across key formats, and resets history on direct value assignment", () => {
		setKittyProtocolActive(false);
		const env = createTestEnv(30, 4);
		const input = new Input();
		env.document.root.append(input);
		input.focus();

		let inputEvents = 0;
		input.addEventListener("input", () => inputEvents++);

		for (const ch of "alpha") env.sendKey(input, ch);
		env.sendKey(input, " ");
		for (const ch of "beta") env.sendKey(input, ch);
		assert.strictEqual(input.value, "alpha beta");
		assert.strictEqual(inputEvents, 10);

		env.sendKey(input, "\x1bz");
		assert.strictEqual(input.value, "alpha ");
		env.sendKey(input, "\x1f");
		assert.strictEqual(input.value, "alpha");
		env.sendKey(input, "\x1b[122;9u");
		assert.strictEqual(input.value, "");
		assert.strictEqual(input.undo(), false);

		env.sendKey(input, "\x1bZ");
		assert.strictEqual(input.value, "alpha");
		env.sendKey(input, "\x1b[46;5u");
		assert.strictEqual(input.value, "alpha ");
		env.sendKey(input, "\x1b[122;10u");
		assert.strictEqual(input.value, "alpha beta");
		assert.strictEqual(input.redo(), false);

		const beforeAssignEvents = inputEvents;
		input.value = "reset\nline";
		assert.strictEqual(input.value, "resetline");
		assert.strictEqual(inputEvents, beforeAssignEvents);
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
		area.addMark({ start: 0, end: 4 });
		area.clearMarks();
		assert.strictEqual(area.marks.length, 0);
	});

	it("scrolls TextArea with wheel, chains overscroll, hides off-screen caret, and computes getClientRects", () => {
		const env = createTestEnv(16, 6, { copyOnSelect: true });
		const outer = new ScrollView();
		Object.assign(outer.style, { height: 6, scrollbarWidth: "none" });
		const area = new TextArea();
		Object.assign(area.style, { height: 3, scrollbarWidth: "thin" });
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
		assert.deepStrictEqual(area.getClientRects(area.value.length, area.value.length), [
			{ x: 10, y: 2, width: 1, height: 1 },
		]);

		env.pointer.handle(ptr("wheel", 2, 1, { button: "none", wheelDelta: -4 }), false);
		env.render();
		assert.strictEqual(area.scrollTop, 1);
		assert.strictEqual(scrollEvents, 1);
		assert.strictEqual(env.cursor(), null);
		assert.deepStrictEqual(area.getClientRects(area.value.length, area.value.length), []);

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
