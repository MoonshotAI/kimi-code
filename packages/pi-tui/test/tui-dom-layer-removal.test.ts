import assert from "node:assert";
import { describe, it } from "node:test";
import { Box as LegacyBox } from "../src/components/box.ts";
import { VStack } from "../src/components/v-stack.ts";
import { DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { Box, type Element } from "../src/dom/element.ts";
import { Popover } from "../src/dom/popover.ts";
import { TextBlock } from "../src/dom/text.ts";
import { Input, TextArea } from "../src/dom/text-control.ts";
import type { Component, Focusable } from "../src/tui.ts";
import { TestTui } from "./test-tui.ts";

/** An input box made of elements, as an app shows at the bottom of the screen. */
class Editor implements DomComponent, Focusable {
	focused = false;
	readonly box = new Box();
	readonly field = new TextArea();

	constructor() {
		this.field.autoFocus = true;
		this.box.append(this.field);
	}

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
	value = "";

	render(): readonly string[] {
		return [`> ${this.value}`];
	}

	handleInput(data: string): void {
		this.value += data;
	}

	invalidate(): void {}
}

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

type Layer = Dialog | Popover;

function layerWithField(Kind: typeof Dialog | typeof Popover): { readonly layer: Layer; readonly field: Input } {
	const layer = new Kind();
	const field = new Input();
	field.autoFocus = true;
	layer.append(new TextBlock("a layer"), field);
	return { layer, field };
}

function open(layer: Layer): void {
	if (layer instanceof Dialog) layer.showModal();
	else layer.show();
}

async function startScreen() {
	const tui = new TestTui(40, 12);
	const editor = new Editor();
	const panel = new Panel();
	const panels = new LegacyBox(0, 0);
	panels.addChild(panel);
	const editorOnly = new VStack([{ component: editor, basis: "auto", shrink: 0 }]);
	tui.host.setLayoutRoot(
		new VStack([
			{ component: panels, basis: 3, shrink: 0 },
			{ component: editor, basis: "auto", shrink: 0 },
		]),
	);
	tui.host.setFocus(editor);
	await tui.start();
	const type = async (text: string): Promise<void> => {
		tui.terminal.sendInput(text);
		await tui.flush();
	};
	await type("a");
	assert.strictEqual(editor.field.value, "a");
	return { tui, editor, editorOnly, panel, panels, type };
}

type Screen = Awaited<ReturnType<typeof startScreen>>;

const KINDS = [Dialog, Popover] as const;

/** The ways an element that holds open layers leaves the document without a close() of its layers. */
const WAYS: readonly { readonly name: string; readonly leave: (screen: Screen, holder: Box, layers: Element) => void }[] = [
	{ name: "removed itself", leave: (_screen, _holder, layers) => layers.remove() },
	{ name: "removed with an ancestor", leave: (_screen, holder) => holder.remove() },
	{ name: "replaced in its parent", leave: (_screen, holder) => holder.replaceChildren(new TextBlock("other")) },
	{ name: "moved to another parent", leave: ({ panel }, _holder, layers) => panel.box.append(new Box(), layers) },
	{ name: "gone with the component that shows it", leave: ({ panels }) => panels.clear() },
	{ name: "gone with the layout that shows it", leave: ({ editorOnly, tui }) => tui.host.setLayoutRoot(editorOnly) },
];

describe("The focus when an open Dialog or Popover leaves the document without close()", () => {
	for (const Kind of KINDS) {
		for (const { name, leave } of WAYS) {
			it(`goes back to the input box from a ${Kind.name} ${name}`, async () => {
				const screen = await startScreen();
				const { tui, editor, panel, type } = screen;
				const holder = new Box();
				const { layer, field } = layerWithField(Kind);
				let closed = 0;
				(layer as Element).addEventListener("close" as never, () => closed++);
				holder.append(layer);
				panel.box.append(holder);
				open(layer);
				await type("b");
				assert.deepStrictEqual([field.value, editor.field.value], ["b", "a"]);

				leave(screen, holder, layer);
				await tui.draw();
				await type("c");
				assert.deepStrictEqual([field.value, editor.field.value], ["b", "ac"]);
				assert.strictEqual(tui.document.activeElement, editor.field);
				assert.strictEqual(tui.host.getFocusedComponent(), editor);
				assert.deepStrictEqual([layer.open, closed], [false, 0]);
				assert.strictEqual(tui.terminal.getCursorPosition().x, 2);
				tui.stop();
			});
		}

		it(`goes back to an input box that is not made of elements from a ${Kind.name}`, async () => {
			const tui = new TestTui(40, 12);
			const editor = new OldEditor();
			tui.host.addChild(editor);
			tui.host.setFocus(editor);
			await tui.start();
			const { layer, field } = layerWithField(Kind);
			tui.document.root.append(layer);
			open(layer);
			tui.terminal.sendInput("b");
			layer.remove();
			tui.terminal.sendInput("c");
			assert.deepStrictEqual([field.value, editor.value, editor.focused], ["b", "c", true]);
			tui.stop();
		});

		it(`goes back to the component of the input box when that got a new field under a ${Kind.name}`, async () => {
			const { tui, editor, panel, type } = await startScreen();
			const { layer } = layerWithField(Kind);
			panel.box.append(layer);
			open(layer);
			await type("b");
			const field = new TextArea();
			field.autoFocus = true;
			editor.box.replaceChildren(field);
			await tui.draw();

			layer.remove();
			await type("c");
			assert.strictEqual(field.value, "c");
			tui.stop();
		});

		it(`stays where it is when it is not in the ${Kind.name}`, async () => {
			const { tui, editor, panel, type } = await startScreen();
			const under = layerWithField(Kind);
			const { layer, field } = layerWithField(Popover);
			panel.box.append(under.layer, layer);
			open(under.layer);
			open(layer);
			under.layer.remove();
			await type("b");
			assert.deepStrictEqual([field.value, under.field.value, editor.field.value], ["b", "", "a"]);

			layer.close();
			await type("c");
			assert.strictEqual(editor.field.value, "ac");
			tui.stop();
		});
	}

	for (const Lower of KINDS) {
		for (const Upper of KINDS) {
			const pair = `a ${Upper.name} over a ${Lower.name}`;

			it(`goes back to the lower one when the upper one of ${pair} goes, and to the input box when both are gone`, async () => {
				for (const inside of [true, false]) {
					const { tui, editor, panel, type } = await startScreen();
					const lower = layerWithField(Lower);
					const upper = layerWithField(Upper);
					panel.box.append(lower.layer);
					(inside ? lower.layer : panel.box).append(upper.layer);
					open(lower.layer);
					open(upper.layer);
					await type("b");
					upper.layer.remove();
					await type("c");
					lower.layer.remove();
					await type("d");
					const values = [upper.field.value, lower.field.value, editor.field.value];
					assert.deepStrictEqual(values, ["b", "c", "ad"], inside ? "one in the other" : "side by side");
					tui.stop();
				}
			});

			it(`goes back to the input box when ${pair} go at once`, async () => {
				for (const inside of [true, false]) {
					for (const leave of [
						(holder: Box) => holder.remove(),
						(holder: Box) => holder.replaceChildren(),
					]) {
						const { tui, editor, panel, type } = await startScreen();
						const holder = new Box();
						const lower = layerWithField(Lower);
						const upper = layerWithField(Upper);
						panel.box.append(holder);
						holder.append(lower.layer);
						(inside ? lower.layer : holder).append(upper.layer);
						open(lower.layer);
						open(upper.layer);
						await type("b");
						leave(holder);
						await type("c");
						const values = [upper.field.value, lower.field.value, editor.field.value];
						assert.deepStrictEqual(values, ["b", "", "ac"], inside ? "one in the other" : "side by side");
						tui.stop();
					}
				}
			});
		}
	}

	it("goes to the dialog under a layer whose opener is gone, and to the input box when both go at once", async () => {
		for (const Kind of KINDS) {
			for (const atOnce of [false, true]) {
				const { tui, editor, panel, type } = await startScreen();
				const holder = new Box();
				const lower = layerWithField(Dialog);
				const other = new Input();
				lower.layer.append(other);
				const upper = layerWithField(Kind);
				panel.box.append(holder);
				holder.append(lower.layer, upper.layer);
				open(lower.layer);
				other.focus();
				open(upper.layer);
				other.remove();

				if (atOnce) holder.remove();
				else upper.layer.remove();
				await type("c");
				assert.deepStrictEqual([lower.field.value, editor.field.value], atOnce ? ["", "ac"] : ["c", "a"], Kind.name);
				tui.stop();
			}
		}
	});

	it("leaves a dialog in which nothing had the focus", async () => {
		const { tui, editor, panel, type } = await startScreen();
		const { layer, field } = layerWithField(Dialog);
		panel.box.append(layer);
		open(layer);
		field.blur();
		assert.strictEqual(tui.document.activeElement, null);
		layer.remove();
		await type("c");
		assert.strictEqual(editor.field.value, "ac");
		tui.stop();
	});

	it("is back in the input box after a stop and a start took a popover of the page away", async () => {
		const { tui, editor, panel, type } = await startScreen();
		const { layer } = layerWithField(Popover);
		panel.box.append(layer);
		open(layer);
		await type("b");
		tui.stop();
		await tui.start();
		await type("c");
		assert.strictEqual(editor.field.value, "ac");
		tui.stop();
	});

	it("sends one blur and one focus event for the way back", async () => {
		const { tui, editor, panel } = await startScreen();
		const holder = new Box();
		const lower = layerWithField(Dialog);
		const upper = layerWithField(Dialog);
		panel.box.append(holder);
		lower.layer.append(upper.layer);
		holder.append(lower.layer);
		open(lower.layer);
		open(upper.layer);
		const events: string[] = [];
		upper.field.addEventListener("blur", () => events.push("upper blur"));
		lower.field.addEventListener("focus", () => events.push("lower focus"));
		editor.field.addEventListener("focus", () => events.push("editor focus"));
		holder.remove();
		assert.deepStrictEqual(events, ["upper blur", "editor focus"]);
		tui.stop();
	});
});
