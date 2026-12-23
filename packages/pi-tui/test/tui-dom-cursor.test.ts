import assert from "node:assert";
import { describe, it } from "node:test";
import { Editor } from "../src/components/editor.ts";
import { ScrollView } from "../src/components/scroll-view.ts";
import { Text } from "../src/components/text.ts";
import { VStack } from "../src/components/v-stack.ts";
import { AnsiComponentElement } from "../src/dom/ansi-component-element.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { CURSOR_MARKER } from "../src/tui.ts";
import { TuiAltScreen } from "../src/tui-alt-screen.ts";
import { TuiDomScreen } from "../src/tui-dom-screen.ts";
import { RecordingTerminal, TestTui } from "./test-tui.ts";
import { defaultEditorTheme } from "./test-themes.ts";

const COLUMNS = 30;
const ROWS = 12;
const LEFT = "\x1b[D";

interface Shown {
	readonly cursor: { x: number; y: number };
	readonly viewport: string[];
	readonly terminal: RecordingTerminal;
}

async function show(host: "alt" | "dom", text: string, keys: readonly string[] = []): Promise<Shown> {
	const terminal = new RecordingTerminal(COLUMNS, ROWS, { matchVisibleWidth: true });
	const tui = host === "dom" ? new TuiDomScreen(terminal) : new TuiAltScreen(terminal);
	const editor = new Editor(tui, defaultEditorTheme);
	tui.setLayoutRoot(
		new VStack([
			{
				component: new ScrollView(new Text("transcript", 0, 0), { follow: "end", primary: true }),
				basis: 0,
				grow: 1,
				minSize: 1,
			},
			{ component: editor, basis: "auto", minSize: 1 },
		]),
	);
	tui.setFocus(editor);
	tui.start();
	editor.setText(text);
	for (const key of keys) terminal.sendInput(key);
	tui.requestRender();
	await terminal.waitForRender();
	const shown = { cursor: terminal.getCursorPosition(), viewport: terminal.getViewport(), terminal };
	tui.stop({ preserveScreen: true });
	return shown;
}

function find(viewport: readonly string[], text: string): { x: number; y: number } {
	const rows = viewport.flatMap((line, y) => (line.includes(text) ? [{ x: line.indexOf(text), y }] : []));
	assert.strictEqual(rows.length, 1, `${text} shows once`);
	return rows[0]!;
}

describe("TuiDomScreen cursor and blank cells", () => {
	const text = `first line\n${"abcdefghij".repeat(5)}Z`;

	it("puts the hardware cursor after the end of a wrapped multi-line input, where TuiAltScreen puts it", async () => {
		const [alt, dom] = [await show("alt", text), await show("dom", text)];
		const end = find(dom.viewport, "Z");
		assert.deepStrictEqual(dom.cursor, { x: end.x + 1, y: end.y });
		assert.deepStrictEqual(dom.cursor, alt.cursor);
		assert.deepStrictEqual(dom.viewport.map((line) => line.trimEnd()), alt.viewport.map((line) => line.trimEnd()));
	});

	it("puts the hardware cursor on a wrapped row the cursor moves back into, where TuiAltScreen puts it", async () => {
		const end = find((await show("dom", text)).viewport, "Z");
		const keys = Array.from({ length: end.x + 2 }, () => LEFT);
		const [alt, dom] = [await show("alt", text, keys), await show("dom", text, keys)];
		const above = dom.viewport[end.y - 1]!.trimEnd();
		assert.deepStrictEqual(dom.cursor, { x: above.length - 1, y: end.y - 1 });
		assert.deepStrictEqual(dom.cursor, alt.cursor);
		assert.deepStrictEqual(dom.viewport.map((line) => line.trimEnd()), alt.viewport.map((line) => line.trimEnd()));
	});

	it("leaves blank cells on the terminal's default background, as TuiAltScreen does", async () => {
		for (const host of ["alt", "dom"] as const) {
			const shown = await show(host, text);
			const transcriptRow = find(shown.viewport, "transcript").y;
			const blanks: { x: number; y: number }[] = [];
			for (let y = 0; y < ROWS; y++) {
				for (let x = 0; x < COLUMNS; x++) {
					const atCursor = x === shown.cursor.x && y === shown.cursor.y;
					if (shown.terminal.getCell(x, y).chars === " " && !atCursor) blanks.push({ x, y });
				}
			}
			assert.ok(blanks.some(({ y }) => y === transcriptRow + 1), `${host}: an empty transcript row is checked`);
			assert.ok(blanks.some(({ x, y }) => y === transcriptRow && x > 0), `${host}: the rest of a text row is checked`);
			const withBackground = blanks.filter(({ x, y }) => shown.terminal.getCell(x, y).bgMode !== 0);
			assert.deepStrictEqual(withBackground, [], `${host}: blank cells with a background`);
		}
	});

	it("forwards CURSOR_MARKER from top-layer AnsiComponentElement leaves to the hardware cursor", async () => {
		const tui = new TestTui(30, 8);
		await tui.start();
		const dialog = new Dialog();
		Object.assign(dialog.style, { width: 16, height: 3 });
		dialog.append(
			new AnsiComponentElement({
				render: () => [`ab${CURSOR_MARKER}cd`],
				invalidate: () => {},
			}),
		);
		tui.host.document.root.append(dialog);
		dialog.showModal();
		await tui.draw();

		const rect = dialog.getBoundingClientRect();
		assert.deepStrictEqual(tui.terminal.getCursorPosition(), { x: rect.x + 2, y: rect.y });
		tui.stop();
	});
});
