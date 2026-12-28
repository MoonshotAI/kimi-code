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

/** The events that a closing layer or an element that loses the focus sends, by the element they are sent to. */
function heardBy(elements: Readonly<Record<string, Element>>): string[] {
	const heard: string[] = [];
	for (const [name, element] of Object.entries(elements)) {
		for (const type of ["blur", "focusout", "focus", "close"]) {
			element.addEventListener(type as "blur", () => heard.push(`${type} ${name}`));
		}
	}
	return heard;
}

describe("The focus when an open Dialog or Popover leaves the document without close()", () => {
	for (const Kind of KINDS) {
		for (const { name, leave } of WAYS) {
			it(`goes nowhere, without an event, from a ${Kind.name} ${name}`, async () => {
				const screen = await startScreen();
				const { tui, editor, panel, type } = screen;
				const holder = new Box();
				const { layer, field } = layerWithField(Kind);
				holder.append(layer);
				panel.box.append(holder);
				open(layer);
				await type("b");
				assert.deepStrictEqual([field.value, editor.field.value], ["b", "a"]);

				const heard = heardBy({ layer, field, editor: editor.field });
				leave(screen, holder, layer);
				await tui.draw();
				assert.strictEqual(tui.document.activeElement, null);
				assert.strictEqual(tui.host.getFocusedComponent(), null);
				assert.deepStrictEqual([layer.open, heard], [false, []]);

				const keys: string[] = [];
				tui.document.root.addEventListener("keydown", (event) => keys.push(event.key));
				await type("c");
				assert.deepStrictEqual([field.value, editor.field.value, keys], ["b", "a", ["c"]]);
				tui.host.setFocus(editor);
				await type("d");
				assert.strictEqual(editor.field.value, "ad");
				tui.stop();
			});
		}

		it(`stays out of an input box that is not made of elements when a ${Kind.name} leaves, and goes back when it closes`, async () => {
			for (const [close, value] of [
				[false, ""],
				[true, "c"],
			] as const) {
				const tui = new TestTui(40, 12);
				const editor = new OldEditor();
				tui.host.addChild(editor);
				tui.host.setFocus(editor);
				await tui.start();
				const { layer, field } = layerWithField(Kind);
				tui.document.root.append(layer);
				open(layer);
				tui.terminal.sendInput("b");
				if (close) layer.close();
				layer.remove();
				tui.terminal.sendInput("c");
				assert.deepStrictEqual([field.value, editor.value, editor.focused], ["b", value, close]);
				tui.stop();
			}
		});

		it(`goes back to the component of the input box when that got a new field under a ${Kind.name} that closes`, async () => {
			const { tui, editor, panel, type } = await startScreen();
			const { layer } = layerWithField(Kind);
			panel.box.append(layer);
			open(layer);
			await type("b");
			const field = new TextArea();
			field.autoFocus = true;
			editor.box.replaceChildren(field);
			await tui.draw();

			layer.close();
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
			it(`goes nowhere when a ${Upper.name} over a ${Lower.name} goes, or both go at once`, async () => {
				for (const inside of [true, false]) {
					for (const both of [true, false]) {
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
						const heard = heardBy({ upper: upper.layer, "upper field": upper.field, lower: lower.layer });
						(both ? holder : upper.layer).remove();
						await type("c");
						const where = `${inside ? "one in the other" : "side by side"}, ${both ? "both" : "the upper one"}`;
						const values = [upper.field.value, lower.field.value, editor.field.value];
						assert.deepStrictEqual(values, ["b", "", "a"], where);
						assert.deepStrictEqual([upper.layer.open, lower.layer.open], [false, !both], where);
						assert.deepStrictEqual([tui.document.activeElement, heard], [null, []], where);

						if (!both) {
							// The lower one still knows what had the focus before it.
							lower.field.focus();
							lower.layer.close();
							await type("d");
							assert.strictEqual(editor.field.value, "ad", where);
						}
						tui.stop();
					}
				}
			});
		}
	}

	it("is back in the input box after a stop and a start took a popover of the page away", async () => {
		const { tui, editor, panel, type } = await startScreen();
		const { layer } = layerWithField(Popover);
		panel.box.append(layer);
		open(layer);
		await type("b");
		tui.stop();
		assert.strictEqual(layer.open, false);
		await tui.start();
		await type("c");
		assert.strictEqual(editor.field.value, "ac");
		tui.stop();
	});
});
