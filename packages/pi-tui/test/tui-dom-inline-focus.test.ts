import assert from "node:assert";
import { after, before, describe, it } from "node:test";
import { Box as LegacyBox } from "../src/components/box.ts";
import { ScrollView } from "../src/components/scroll-view.ts";
import { Text } from "../src/components/text.ts";
import { VStack } from "../src/components/v-stack.ts";
import { AnsiComponentElement, DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { Box } from "../src/dom/element.ts";
import { TextBlock } from "../src/dom/text.ts";
import { Input, TextArea } from "../src/dom/text-control.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import { type Component, Container, type Focusable } from "../src/tui.ts";
import { TuiAltScreen } from "../src/tui-alt-screen.ts";
import { TuiDomScreen } from "../src/tui-dom-screen.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";
import { TestTui } from "./test-tui.ts";

class InlineEditorComponent implements DomComponent, Focusable {
	focused = false;
	readonly box = new Box();
	readonly textArea = new TextArea();
	readonly legacyInputs: string[] = [];

	constructor() {
		this.textArea.autoFocus = true;
		this.box.append(this.textArea);
	}

	[DOM_ELEMENT](): Box {
		return this.box;
	}

	render(): readonly string[] {
		return [];
	}

	handleInput(data: string): void {
		this.legacyInputs.push(data);
	}

	invalidate(): void {}
}

class MultiFieldFormComponent implements DomComponent, Focusable {
	focused = false;
	readonly box = new Box();
	readonly first = new Input();
	readonly second = new Input();

	constructor() {
		this.first.autoFocus = true;
		Object.assign(this.first.style, { height: 1 });
		Object.assign(this.second.style, { height: 1 });
		this.box.append(this.first, this.second);
	}

	[DOM_ELEMENT](): Box {
		return this.box;
	}

	render(): readonly string[] {
		return [];
	}

	invalidate(): void {}
}

class WrapperGutter extends Container implements DomComponent {
	private readonly box = new Box();
	private shown: readonly Component[] = [];

	[DOM_ELEMENT](): Box {
		const { children } = this;
		// A child that is put back loses the focus, so only a change to the children replaces them.
		if (children.length !== this.shown.length || children.some((child, index) => child !== this.shown[index])) {
			this.shown = [...children];
			this.box.replaceChildren(
				...children.map((child) => (DOM_ELEMENT in child ? (child as DomComponent)[DOM_ELEMENT]() : new AnsiComponentElement(child))),
			);
		}
		return this.box;
	}
}

class LegacyFocusable implements Component, Focusable {
	focused = false;
	readonly inputs: string[] = [];

	render(): readonly string[] {
		return ["legacy"];
	}

	handleInput(data: string): void {
		this.inputs.push(data);
	}

	invalidate(): void {}
}

function mousePress(tui: TestTui, button: number, x: number, y: number): void {
	tui.terminal.sendInput(`\x1b[<${button};${x + 1};${y + 1}M`);
}

function mouseRelease(tui: TestTui, button: number, x: number, y: number): void {
	tui.terminal.sendInput(`\x1b[<${button};${x + 1};${y + 1}m`);
}

describe("TuiDomScreen inline DomComponent focus ownership, autoFocus, and right-click paste", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("activates autoFocus on newly mounted inline DomComponents (including inside DomComponent wrapper containers) and preserves getFocusedComponent ownership", async () => {
		const tui = new TestTui(32, 8);
		const gutter = new WrapperGutter();
		const editor = new InlineEditorComponent();
		const legacy = new LegacyFocusable();
		gutter.addChild(editor);

		const slot = new VStack([{ component: gutter, basis: "auto", shrink: 0 }]);
		const root = new VStack([
			{ component: legacy, basis: 1, shrink: 0 },
			{ component: slot, basis: "auto", shrink: 0 },
		]);

		tui.host.setLayoutRoot(root);
		tui.host.setFocus(editor);
		assert.strictEqual(tui.host.getFocusedComponent(), editor);
		assert.strictEqual(editor.focused, true);
		assert.strictEqual(tui.host.document.activeElement, null);

		await tui.start();
		await tui.draw();

		assert.strictEqual(tui.host.document.activeElement, editor.textArea);
		assert.strictEqual(tui.host.getFocusedComponent(), editor);
		assert.strictEqual(editor.focused, true);
		assert.strictEqual(tui.host.elementOf(editor), editor.box);

		tui.terminal.sendInput("你好");
		await tui.draw();
		assert.strictEqual(editor.textArea.value, "你好");
		assert.deepStrictEqual(editor.legacyInputs, []);
		assert.deepStrictEqual(tui.terminal.getCursorPosition(), { x: 4, y: 1 });

		const form = new MultiFieldFormComponent();
		gutter.clear();
		gutter.addChild(form);
		tui.host.setFocus(form);
		assert.strictEqual(tui.host.getFocusedComponent(), form);
		assert.strictEqual(editor.focused, false);
		assert.strictEqual(form.focused, true);
		await tui.draw();

		assert.strictEqual(tui.host.document.activeElement, form.first);
		assert.strictEqual(tui.host.getFocusedComponent(), form);

		mousePress(tui, 0, 0, 2);
		mouseRelease(tui, 0, 0, 2);
		await tui.draw();
		assert.strictEqual(tui.host.document.activeElement, form.second);
		assert.strictEqual(tui.host.getFocusedComponent(), form);
		assert.strictEqual(form.focused, true);

		tui.host.setFocus(form);
		assert.strictEqual(tui.host.document.activeElement, form.second);
		assert.strictEqual(tui.host.getFocusedComponent(), form);

		tui.host.setFocus(legacy);
		assert.strictEqual(tui.host.document.activeElement, null);
		assert.strictEqual(tui.host.getFocusedComponent(), legacy);
		assert.strictEqual(form.focused, false);
		assert.strictEqual(legacy.focused, true);

		tui.terminal.sendInput("k");
		await tui.draw();
		assert.deepStrictEqual(legacy.inputs, ["k"]);

		mousePress(tui, 0, 0, 1);
		mouseRelease(tui, 0, 0, 1);
		await tui.draw();
		assert.strictEqual(tui.host.document.activeElement, form.first);
		assert.strictEqual(tui.host.getFocusedComponent(), form);
		assert.strictEqual(legacy.focused, false);
		assert.strictEqual(form.focused, true);

		tui.host.setFocus(null);
		assert.strictEqual(tui.host.document.activeElement, null);
		assert.strictEqual(tui.host.getFocusedComponent(), null);
		assert.strictEqual(form.focused, false);

		tui.host.setFocus(form);
		assert.strictEqual(tui.host.document.activeElement, form.first);
		assert.strictEqual(tui.host.getFocusedComponent(), form);

		const modal = new Dialog();
		const modalInput = new Input();
		modalInput.autoFocus = true;
		modal.append(new TextBlock("Modal"), modalInput);
		tui.host.document.root.append(modal);
		modal.showModal();
		await tui.draw();
		assert.strictEqual(tui.host.document.activeElement, modalInput);
		assert.strictEqual(tui.host.getFocusedComponent(), null);
		assert.strictEqual(form.focused, false);

		modal.close();
		await tui.draw();
		assert.strictEqual(tui.host.document.activeElement, form.first);
		assert.strictEqual(tui.host.getFocusedComponent(), form);
		assert.strictEqual(form.focused, true);

		tui.stop();
	});

	it("re-activates autoFocus when a focused DomComponent swaps its mounted root box and restores inline focus after search closes", async () => {
		class SwappableDock implements DomComponent, Focusable {
			focused = false;
			currentBox = new Box();
			currentInput = new Input();

			constructor() {
				this.rebuild("first");
			}

			rebuild(placeholder: string): void {
				const box = new Box();
				const input = new Input();
				input.autoFocus = true;
				input.placeholder = placeholder;
				box.append(input);
				this.currentBox = box;
				this.currentInput = input;
			}

			[DOM_ELEMENT](): Box {
				return this.currentBox;
			}

			render(): readonly string[] {
				return [];
			}

			invalidate(): void {}
		}

		const tui = new TestTui(48, 10);
		const dock = new SwappableDock();
		tui.host.setFocus(dock);
		await tui.start();
		await tui.draw();
		assert.strictEqual(tui.host.document.activeElement, null);
		assert.strictEqual(tui.host.getFocusedComponent(), dock);

		const transcript = new Box();
		transcript.append(new TextBlock("searchable transcript line"));
		const transcriptComp: DomComponent = {
			[DOM_ELEMENT]: () => transcript,
			render: () => ["searchable transcript line"],
			invalidate: () => {},
		};
		const { ScrollView: LegacyScrollView } = await import("../src/components/scroll-view.ts");
		const primary = new LegacyScrollView(transcriptComp, { primary: true });
		tui.host.setLayoutRoot(
			new VStack([
				{ component: primary, basis: 0, grow: 1, minSize: 1 },
				{ component: dock, basis: "auto", shrink: 0 },
			]),
		);
		await tui.draw();
		const firstInput = dock.currentInput;
		assert.strictEqual(tui.host.document.activeElement, firstInput);
		assert.strictEqual(tui.host.getFocusedComponent(), dock);
		assert.strictEqual(dock.focused, true);

		dock.rebuild("second");
		tui.host.requestRender();
		await tui.draw();
		assert.notStrictEqual(dock.currentInput, firstInput);
		assert.strictEqual(tui.host.document.activeElement, dock.currentInput);
		assert.strictEqual(tui.host.getFocusedComponent(), dock);
		assert.strictEqual(dock.focused, true);

		tui.host.openSearch();
		await tui.draw();
		assert.strictEqual(dock.focused, false);
		assert.notStrictEqual(tui.host.getFocusedComponent(), dock);
		assert.ok(tui.host.document.activeElement instanceof Input);
		assert.notStrictEqual(tui.host.document.activeElement, dock.currentInput);

		tui.host.handleInput("\x1b[200~searchable\x1b[201~");
		await tui.draw();
		assert.strictEqual((tui.host.document.activeElement as Input).value, "searchable");

		tui.terminal.sendInput("\x1b");
		await tui.draw();
		assert.strictEqual(tui.host.document.activeElement, dock.currentInput);
		assert.strictEqual(tui.host.getFocusedComponent(), dock);
		assert.strictEqual(dock.focused, true);

		tui.stop();
	});

	it("routes right-click paste into inline and modal native TextControls on Windows while suppressing VS Code double-paste", async () => {
		const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");
		const termProgram = process.env.TERM_PROGRAM;
		assert.ok(platformDescriptor);

		const terminal = new VirtualTerminal(32, 8);
		let clipboardText = "粘贴内容";
		let rightClickCalls = 0;
		let host!: TuiDomScreen;
		host = new TuiDomScreen(terminal, {
			onRightClickPaste: () => {
				rightClickCalls += 1;
				if (host.document.activeElement instanceof Input || host.document.activeElement instanceof TextArea) {
					host.handleInput(`\x1b[200~${clipboardText}\x1b[201~`);
				}
			},
		});
		host.setShowHardwareCursor(true);
		const editor = new InlineEditorComponent();
		host.setLayoutRoot(editor);
		host.setFocus(editor);

		try {
			Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
			delete process.env.TERM_PROGRAM;
			host.start();
			await terminal.waitForRender();

			assert.strictEqual(host.document.activeElement, editor.textArea);
			terminal.sendInput("\x1b[<2;2;1M");
			terminal.sendInput("\x1b[<2;2;1m");
			await terminal.waitForRender();
			assert.strictEqual(rightClickCalls, 1);
			assert.strictEqual(editor.textArea.value, "粘贴内容");

			process.env.TERM_PROGRAM = "vscode";
			terminal.sendInput("\x1b[<2;2;1M");
			terminal.sendInput("\x1b[<2;2;1m");
			assert.strictEqual(rightClickCalls, 1);
			assert.strictEqual(editor.textArea.value, "粘贴内容");

			delete process.env.TERM_PROGRAM;
			const dialog = new Dialog();
			const searchInput = new Input();
			searchInput.autoFocus = true;
			Object.assign(dialog.style, { width: 20, height: 3 });
			dialog.append(searchInput);
			host.document.root.append(dialog);
			dialog.showModal();
			await terminal.waitForRender();

			clipboardText = "modal-paste";
			const rect = searchInput.getBoundingClientRect();
			terminal.sendInput(`\x1b[<2;${rect.x + 1};${rect.y + 1}M`);
			terminal.sendInput(`\x1b[<2;${rect.x + 1};${rect.y + 1}m`);
			await terminal.waitForRender();
			assert.strictEqual(rightClickCalls, 2);
			assert.strictEqual(searchInput.value, "modal-paste");
		} finally {
			host.stop();
			Object.defineProperty(process, "platform", platformDescriptor);
			if (termProgram === undefined) delete process.env.TERM_PROGRAM;
			else process.env.TERM_PROGRAM = termProgram;
		}
	});

	it("gives what is typed right after a component got the focus to its field, before a frame showed the component", async () => {
		const opened: { readonly name: string; readonly input: string; readonly value: string }[] = [
			{ name: "keys", input: "ab", value: "ab" },
			{ name: "a paste", input: "\x1b[200~pasted\x1b[201~", value: "pasted" },
		];
		for (const { name, input, value } of opened) {
			const tui = new TestTui(32, 8);
			const first = new InlineEditorComponent();
			tui.host.setLayoutRoot(first);
			tui.host.setFocus(first);
			await tui.start();
			await tui.draw();

			const panel = new InlineEditorComponent();
			tui.host.setLayoutRoot(panel);
			tui.host.setFocus(panel);
			tui.terminal.sendInput(input);
			assert.deepStrictEqual([panel.textArea.value, panel.legacyInputs], [value, []], name);
			assert.strictEqual(first.textArea.value, "", name);
			tui.stop();
		}
	});

	it("gives what is typed to the field of a component that the last frame hid, once a frame shows the component", async () => {
		const tui = new TestTui(32, 8);
		const panel = new InlineEditorComponent();
		const rowless = new LegacyBox();
		rowless.addChild(new VStack([{ component: panel, basis: 1, shrink: 0 }]));
		tui.host.setLayoutRoot(
			new VStack([
				{ component: rowless, basis: 0, grow: 0, shrink: 0, maxSize: 0 },
				{ component: new Text("viewer", 0, 0), basis: 1 },
			]),
		);
		await tui.start();
		await tui.draw();

		tui.host.setLayoutRoot(new VStack([{ component: panel, basis: 1, shrink: 0 }]));
		tui.host.setFocus(panel);
		await tui.draw();
		tui.terminal.sendInput("ab");
		assert.deepStrictEqual([panel.textArea.value, panel.legacyInputs], ["ab", []]);
		tui.stop();
	});

	it("gives the keys after the one that opened a component to its field when they arrive together", async () => {
		const tui = new TestTui(32, 8);
		const first = new InlineEditorComponent();
		const panel = new InlineEditorComponent();
		first.textArea.addEventListener("keydown", (event) => {
			if (event.key !== "Enter") return;
			event.preventDefault();
			tui.host.setLayoutRoot(panel);
			tui.host.setFocus(panel);
		});
		tui.host.setLayoutRoot(first);
		tui.host.setFocus(first);
		await tui.start();
		await tui.draw();

		tui.terminal.sendInput("a\rbc");
		assert.deepStrictEqual([first.textArea.value, panel.textArea.value, panel.legacyInputs], ["a", "bc", []]);
		tui.stop();
	});

	it("sends the first Escape to the focused inline panel and keeps the page selection, whether or not autocomplete is open", async () => {
		class AutocompletePanel extends InlineEditorComponent {
			autocompleteOpen = false;
			closedCount = 0;

			constructor() {
				super();
				this.textArea.addEventListener("keydown", (event) => {
					if (event.key === "Escape") {
						event.preventDefault();
						if (this.autocompleteOpen) {
							this.autocompleteOpen = false;
						} else {
							this.closedCount += 1;
						}
					}
				});
			}

			isShowingAutocomplete(): boolean {
				return this.autocompleteOpen;
			}
		}

		let copied = "";
		const tui = new TestTui(32, 8, {
			copyOnSelect: true,
			copySelection: async (text) => {
				copied = text;
				return true;
			},
		});
		const transcript = new Box();
		transcript.append(new TextBlock("selectable transcript text"));
		const transcriptComp: DomComponent = {
			[DOM_ELEMENT]: () => transcript,
			render: () => ["selectable transcript text"],
			invalidate: () => {},
		};
		const panel = new AutocompletePanel();
		tui.host.setLayoutRoot(
			new VStack([
				{ component: transcriptComp, basis: 2, shrink: 0 },
				{ component: panel, basis: 2, shrink: 0 },
			]),
		);
		tui.host.setFocus(panel);
		await tui.start();
		await tui.draw();

		mousePress(tui, 0, 0, 0);
		tui.terminal.sendInput("\x1b[<32;10;1M");
		mouseRelease(tui, 0, 9, 0);
		await tui.draw();
		assert.strictEqual(tui.host.hasActiveSelection(), true);
		assert.strictEqual(copied, "selectable");
		assert.strictEqual(tui.document.activeElement, null);
		panel.textArea.focus();

		tui.terminal.sendInput("\x1b");
		await tui.draw();
		assert.strictEqual(panel.closedCount, 1);
		assert.strictEqual(tui.host.hasActiveSelection(), true);

		panel.autocompleteOpen = true;
		tui.terminal.sendInput("\x1b");
		await tui.draw();
		assert.strictEqual(panel.autocompleteOpen, false);
		assert.strictEqual(panel.closedCount, 1);
		assert.strictEqual(tui.host.hasActiveSelection(), true);
		tui.stop();
	});

	it("ignores handleInput after stop and resolves hardware cursor on the inline path", async () => {
		const tui = new TestTui(32, 8);
		const editor = new InlineEditorComponent();
		tui.host.setLayoutRoot(editor);
		tui.host.setFocus(editor);
		await tui.start();
		await tui.draw();

		tui.terminal.sendInput("ab");
		await tui.draw();
		assert.deepStrictEqual(tui.terminal.getCursorPosition(), { x: 2, y: 0 });

		tui.stop();
		tui.host.handleInput("xy");
		tui.host.handleInput("\x1b[200~ignored\x1b[201~");
		assert.strictEqual(editor.textArea.value, "ab");
	});
});

describe("TuiDomScreen keys while no element has the focus", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("sends keys and pastes to the root first, and keeps them from the focused component when a listener cancels them", async () => {
		const tui = new TestTui(20, 3);
		const legacy = new LegacyFocusable();
		tui.host.setLayoutRoot(legacy);
		tui.host.setFocus(legacy);
		await tui.start();
		const keys: string[] = [];
		tui.document.root.addEventListener("keydown", (event) => {
			keys.push(event.sequence);
			if (event.key === "x") event.preventDefault();
		});
		const pastes: string[] = [];
		tui.document.root.addEventListener("paste", (event) => {
			pastes.push(event.text);
			if (event.text === "no") event.preventDefault();
		});

		const paste = "\x1b[200~pasted\x1b[201~";
		const release = "\x1b[97;1:3u";
		const cancelled = "\x1b[200~no\x1b[201~";
		for (const input of ["a", "x", "\x1b[1;5A", release, "bc", paste, cancelled]) tui.terminal.sendInput(input);
		assert.strictEqual(tui.document.activeElement, null);
		assert.deepStrictEqual(keys, ["a", "x", "\x1b[1;5A", "b", "c"]);
		assert.deepStrictEqual(pastes, ["pasted", "no"]);
		assert.deepStrictEqual(legacy.inputs, ["a", "\x1b[1;5A", "bc", paste]);

		tui.host.handleInput("dxe");
		assert.deepStrictEqual(keys.slice(5), ["d", "x", "e"]);
		assert.deepStrictEqual(legacy.inputs.slice(4), ["d", "e"]);
		tui.stop();
	});

	it("leaves the prompt keys to the focused component, where TuiAltScreen jumps between the prompts", async () => {
		const jump = async (create: (terminal: VirtualTerminal) => TuiAltScreen | TuiDomScreen) => {
			const terminal = new VirtualTerminal(20, 3);
			const tui = create(terminal);
			const legacy = new LegacyFocusable();
			const prompts = new Text(["\x1b]133;A\x07> one", "a", "\x1b]133;A\x07> two", "b", "c", "d"].join("\n"), 0, 0);
			tui.setLayoutRoot(
				new VStack([
					{ component: new ScrollView(prompts, { follow: "end", primary: true, scrollbar: "hidden" }), basis: 0, grow: 1 },
					{ component: legacy, shrink: 0 },
				]),
			);
			tui.setFocus(legacy);
			tui.start();
			await terminal.waitForRender();
			const tops = [tui.viewportTop];
			for (const key of ["\x1b[1;6A", "\x1b[1;6A", "\x1b[1;6B"]) {
				terminal.sendInput(key);
				await terminal.waitForRender();
				tops.push(tui.viewportTop);
			}
			tui.stop();
			return { tops, inputs: legacy.inputs };
		};

		assert.deepStrictEqual(await jump((terminal) => new TuiAltScreen(terminal)), { tops: [4, 2, 0, 2], inputs: [] });
		assert.deepStrictEqual(await jump((terminal) => new TuiDomScreen(terminal)), {
			tops: [4, 4, 4, 4],
			inputs: ["\x1b[1;6A", "\x1b[1;6A", "\x1b[1;6B"],
		});
	});

	it("types into a field that is not on screen, after the listeners of the field", () => {
		const tui = new TuiDomScreen(new VirtualTerminal(20, 3));
		const field = new TextArea();
		field.addEventListener("keydown", (event) => {
			if (event.sequence === "x") event.preventDefault();
		});
		tui.typeInto(field, "axbc");
		tui.typeInto(field, "\x7f");
		tui.typeInto(field, "\x1b[200~x\r\ny\x1b[201~");
		assert.strictEqual(field.value, "abx\ny");
	});
});
