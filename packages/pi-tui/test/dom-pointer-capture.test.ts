import assert from "node:assert";
import { describe, it } from "node:test";
import { ScrollView as LegacyScrollView } from "../src/components/scroll-view.ts";
import { DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { Box, type Element } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { DocumentPointer, hitTest, type PointerInput } from "../src/dom/pointer.ts";
import { Popover } from "../src/dom/popover.ts";
import { Span, TextBlock } from "../src/dom/text.ts";
import { Input } from "../src/dom/text-control.ts";
import { TestTui } from "./test-tui.ts";

function createHarness(columns = 30, rows = 10) {
	const document = new TuiDocument({ requestRender: () => {} });
	const pointer = new DocumentPointer(document);
	const render = (): void => {
		layoutDocument(document, columns, rows);
		paintDocument(document, new CellBuffer(columns, rows));
	};
	return { document, pointer, render };
}

function input(type: PointerInput["type"], x: number, y: number): PointerInput {
	return {
		type,
		x,
		y,
		button: type === "move" ? "none" : "left",
		shift: false,
		alt: false,
		ctrl: false,
	};
}

const sgrPress = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}M`;
const sgrDrag = (x: number, y: number) => `\x1b[<32;${x + 1};${y + 1}M`;
const sgrMove = (x: number, y: number) => `\x1b[<35;${x + 1};${y + 1}M`;
const sgrRelease = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}m`;

function mounted(root: Box): DomComponent {
	return { [DOM_ELEMENT]: () => root, render: () => [], invalidate: () => {} };
}

describe("DOM pointer capture and inline Span hit-testing", () => {
	it("throws when disconnected and silently no-ops when no button is pressed", () => {
		const orphan = new Box();
		assert.strictEqual(orphan.hasPointerCapture(), false);
		assert.throws(() => orphan.setPointerCapture(), /disconnected/);
		orphan.releasePointerCapture();

		const { document, pointer, render } = createHarness(20, 4);
		const target = new Box();
		Object.assign(target.style, { width: 6, height: 2 });
		document.root.append(target);
		render();

		let moveHasCapture = false;
		target.addEventListener("pointermove", () => {
			target.setPointerCapture();
			moveHasCapture = target.hasPointerCapture();
		});
		pointer.handle(input("move", 2, 0), false);
		assert.strictEqual(moveHasCapture, false);
		assert.strictEqual(target.hasPointerCapture(), false);
	});

	it("matches Chrome 159 capture event order, bubbling lostpointercapture, click targeting, and hover reconciliation", () => {
		const { document, pointer, render } = createHarness(20, 4);
		const row = new Box();
		row.style.flexDirection = "row";
		const handle = new Box();
		Object.assign(handle.style, { width: 1, height: 3 });
		const other = new Box();
		Object.assign(other.style, { width: 10, height: 3 });
		row.append(handle, other);
		document.root.append(row);
		render();

		const log: string[] = [];
		const nameOf = (el: Element): string => (el === handle ? "handle" : el === other ? "other" : el === row ? "row" : "root");
		for (const [label, el] of [
			["handle", handle],
			["other", other],
			["row", row],
		] as const) {
			for (const type of ["pointerenter", "pointerleave"] as const) {
				el.addEventListener(type, () => log.push(`${label}:${type}`));
			}
		}
		handle.addEventListener("pointerdown", () => {
			assert.strictEqual(handle.hasPointerCapture(), false);
			handle.setPointerCapture();
			assert.strictEqual(handle.hasPointerCapture(), true);
		});
		for (const type of ["pointerdown", "pointermove", "pointerup", "lostpointercapture", "click"] as const) {
			handle.addEventListener(type, (event) => {
				log.push(
					`handle:${type}:target=${nameOf(event.target)}:cap=${handle.hasPointerCapture()}${
						"detail" in event && type === "click" ? `:detail=${event.detail}` : ""
					}`,
				);
			});
		}
		row.addEventListener("lostpointercapture", (event) => {
			log.push(`row:lostpointercapture:bubble:target=${nameOf(event.target)}:cap=${handle.hasPointerCapture()}`);
		});
		other.addEventListener("pointermove", () => log.push("other:pointermove"));
		other.addEventListener("pointerup", () => log.push("other:pointerup"));
		other.addEventListener("click", () => log.push("other:click"));

		pointer.handle(input("move", 0, 1), false);
		assert.deepStrictEqual(log, [
			"handle:pointermove:target=handle:cap=false",
			"row:pointerenter",
			"handle:pointerenter",
		]);
		log.length = 0;

		assert.strictEqual(pointer.handle(input("press", 0, 1), false), "document");
		assert.strictEqual(pointer.handle(input("drag", 5, 1), false), "document");
		assert.strictEqual(pointer.handle(input("release", 5, 1), false), "document");

		assert.deepStrictEqual(log, [
			"handle:pointerdown:target=handle:cap=true",
			"handle:pointermove:target=handle:cap=true",
			"handle:pointerup:target=handle:cap=true",
			"handle:lostpointercapture:target=handle:cap=false",
			"row:lostpointercapture:bubble:target=handle:cap=false",
			"handle:click:target=handle:cap=false:detail=1",
			"handle:pointerleave",
			"other:pointerenter",
		]);
	});

	it("preserves double-click detail === 2 on a 1-column handle even with 1-cell drag jitter", () => {
		const { document, pointer, render } = createHarness(20, 4);
		const row = new Box();
		row.style.flexDirection = "row";
		const sash = new Box();
		Object.assign(sash.style, { width: 1, height: 3 });
		const pane = new Box();
		Object.assign(pane.style, { width: 10, height: 3 });
		row.append(sash, pane);
		document.root.append(row);
		render();

		const details: number[] = [];
		sash.addEventListener("pointerdown", () => sash.setPointerCapture());
		sash.addEventListener("click", (event) => details.push(event.detail));

		pointer.handle(input("press", 0, 1), false);
		pointer.handle(input("drag", 1, 1), false);
		pointer.handle(input("release", 1, 1), false);

		pointer.handle(input("press", 0, 1), false);
		pointer.handle(input("release", 0, 1), false);

		assert.deepStrictEqual(details, [1, 2]);
	});

	it("converges hover chain to ancestor when pressing a child and capturing on the ancestor, and transfers capture cleanly", () => {
		const { document, pointer, render } = createHarness(20, 4);
		const handle = new Box();
		Object.assign(handle.style, { width: 6, height: 2 });
		const child = new TextBlock("grip");
		handle.append(child);
		const sibling = new Box();
		Object.assign(sibling.style, { width: 6, height: 2 });
		document.root.append(handle, sibling);
		render();

		const log: string[] = [];
		child.addEventListener("pointerenter", () => log.push("child:enter"));
		child.addEventListener("pointerleave", () => log.push("child:leave"));
		handle.addEventListener("pointerenter", () => log.push("handle:enter"));
		handle.addEventListener("pointerleave", () => log.push("handle:leave"));
		handle.addEventListener("lostpointercapture", () => log.push("handle:lost"));
		sibling.addEventListener("lostpointercapture", () => log.push("sibling:lost"));

		handle.addEventListener("pointerdown", () => {
			log.push("handle:down-before-cap");
			handle.setPointerCapture();
			log.push("handle:down-after-cap");
		});

		pointer.handle(input("move", 1, 0), false);
		log.length = 0;

		pointer.handle(input("press", 1, 0), false);
		assert.deepStrictEqual(log, ["handle:down-before-cap", "child:leave", "handle:down-after-cap"]);

		// Transferring capture to another element releases the previous capture holder first.
		sibling.setPointerCapture();
		assert.strictEqual(handle.hasPointerCapture(), false);
		assert.strictEqual(sibling.hasPointerCapture(), true);
		assert.ok(log.includes("handle:lost"));

		// Explicit releasePointerCapture reconciles hover back to (1, 0) -> handle -> child.
		log.length = 0;
		sibling.releasePointerCapture();
		assert.strictEqual(sibling.hasPointerCapture(), false);
		assert.deepStrictEqual(log, ["sibling:lost", "handle:enter", "child:enter"]);

		// Releasing the mouse over sibling now routes pointerup to sibling and click to their LCA (root).
		const clicks: Element[] = [];
		document.root.addEventListener("click", (event) => clicks.push(event.target));
		pointer.handle(input("release", 1, 2), false);
		assert.deepStrictEqual(clicks, [document.root]);
	});

	it("dispatches lostpointercapture on the removed element itself when unmounted during capture, preventing stray click", () => {
		const { document, pointer, render } = createHarness(20, 4);
		const wrapper = new Box();
		const handle = new Box();
		Object.assign(handle.style, { width: 4, height: 2 });
		const other = new Box();
		Object.assign(other.style, { width: 4, height: 2 });
		wrapper.append(handle);
		document.root.append(wrapper, other);
		render();

		const log: string[] = [];
		handle.addEventListener("pointerdown", () => handle.setPointerCapture());
		handle.addEventListener("lostpointercapture", () => log.push(`handle:lost:cap=${handle.hasPointerCapture()}`));
		document.root.addEventListener("lostpointercapture", () => log.push("root:lost"));
		document.root.addEventListener("click", () => log.push("root:click"));
		other.addEventListener("pointerup", () => log.push("other:up"));

		pointer.handle(input("press", 1, 0), false);
		assert.strictEqual(handle.hasPointerCapture(), true);

		handle.remove();
		assert.strictEqual(handle.hasPointerCapture(), false);
		assert.deepStrictEqual(log, ["handle:lost:cap=false"]);

		pointer.handle(input("release", 1, 2), false);
		assert.deepStrictEqual(log, ["handle:lost:cap=false", "other:up"]);
	});

	it("hits inline Spans (including nested and CJK Spans) inside a TextBlock while keeping trailing blank cells on TextBlock", () => {
		const { document, pointer, render } = createHarness(20, 3);
		const block = new TextBlock();
		const outer = new Span();
		const inner = new Span("中文");
		outer.append("A", inner);
		const link = new Span("go");
		link.href = "https://example.com";
		block.append("hi ", outer, " ", link);
		document.root.append(block);
		render();

		// "hi A中文 go" -> cols: 0..1 "hi", 2 " ", 3 "A" (outer), 4..5 "中" (inner), 6..7 "文" (inner), 8 " ", 9..10 "go" (link), 11+ blank
		assert.strictEqual(hitTest(document, 1, 0)?.element, block);
		assert.strictEqual(hitTest(document, 3, 0)?.element, outer);
		assert.strictEqual(hitTest(document, 4, 0)?.element, inner);
		assert.strictEqual(hitTest(document, 7, 0)?.element, inner);
		assert.strictEqual(hitTest(document, 9, 0)?.element, link);
		assert.strictEqual(hitTest(document, 15, 0)?.element, block);

		const hovered: string[] = [];
		outer.addEventListener("pointerenter", () => hovered.push("enter:outer"));
		outer.addEventListener("pointerleave", () => hovered.push("leave:outer"));
		inner.addEventListener("pointerenter", () => hovered.push("enter:inner"));
		inner.addEventListener("pointerleave", () => hovered.push("leave:inner"));

		pointer.handle(input("move", 3, 0), false);
		pointer.handle(input("move", 5, 0), false);
		pointer.handle(input("move", 15, 0), false);
		assert.deepStrictEqual(hovered, ["enter:outer", "enter:inner", "leave:inner", "leave:outer"]);
	});

	it("releases capture on Escape before clearing selection or closing overlays, and suppresses selection drag on TuiDomScreen", async () => {
		const tui = new TestTui(30, 6);
		const root = new Box();
		root.style.flexDirection = "row";
		const handle = new Box();
		Object.assign(handle.style, { width: 2, height: 4 });
		handle.append(new TextBlock("│\n│\n│\n│"));
		const textPane = new Box();
		Object.assign(textPane.style, { flexGrow: 1 });
		textPane.append(new TextBlock("selectable content here"));
		const field = new Input();
		field.value = "hello";
		field.setSelectionRange(0, 5);
		textPane.append(field);
		root.append(handle, textPane);

		const popover = new Popover();
		popover.closeOnEscape = true;
		popover.append(new TextBlock("pop"));
		const dialog = new Dialog();
		dialog.closeOnEscape = true;
		dialog.append(root, popover);
		tui.document.root.append(dialog);

		const events: string[] = [];
		handle.addEventListener("pointerdown", (event) => {
			event.preventDefault();
			handle.setPointerCapture();
			events.push("down");
		});
		handle.addEventListener("pointermove", (event) => events.push(`move:${event.x}`));
		handle.addEventListener("pointerup", () => events.push("up"));
		handle.addEventListener("click", () => events.push("click"));
		handle.addEventListener("lostpointercapture", () => events.push(`lost:cap=${handle.hasPointerCapture()}`));

		try {
			await tui.start();
			dialog.showModal();
			popover.show();
			field.focus();
			await tui.draw();

			const handleRect = handle.getBoundingClientRect();
			tui.terminal.sendInput(sgrPress(handleRect.x, handleRect.y));
			tui.terminal.sendInput(sgrDrag(handleRect.x + 8, handleRect.y));
			assert.strictEqual(handle.hasPointerCapture(), true);
			assert.strictEqual(tui.host.hasActiveSelection(), false);

			// Escape cancels pointer capture FIRST without collapsing Input selection or closing Popover / Dialog!
			tui.terminal.sendInput("\x1b");
			await tui.draw();

			assert.strictEqual(handle.hasPointerCapture(), false);
			assert.strictEqual(popover.open, true);
			assert.strictEqual(dialog.open, true);
			assert.deepStrictEqual([field.selectionStart, field.selectionEnd], [0, 5]);
			assert.deepStrictEqual(events, ["down", `move:${handleRect.x + 8}`, "lost:cap=false"]);

			// Subsequent physical release of the aborted drag does not fire stray pointerup or click.
			tui.terminal.sendInput(sgrRelease(handleRect.x + 8, handleRect.y));
			await tui.draw();
			assert.deepStrictEqual(events, ["down", `move:${handleRect.x + 8}`, "lost:cap=false"]);
		} finally {
			tui.stop();
		}
	});

	it("releases capture and fires lostpointercapture before pointerleave on terminal FOCUS_OUT (\\x1b[O)", async () => {
		const tui = new TestTui(20, 4);
		const root = new Box();
		const handle = new Box();
		Object.assign(handle.style, { width: 4, height: 2 });
		root.append(handle);
		tui.host.setLayoutRoot(new LegacyScrollView(mounted(root), { primary: true, scrollbar: "hidden" }));

		const log: string[] = [];
		handle.addEventListener("pointerdown", () => handle.setPointerCapture());
		handle.addEventListener("lostpointercapture", () => log.push(`lost:cap=${handle.hasPointerCapture()}`));
		handle.addEventListener("pointerleave", () => log.push("leave"));
		handle.addEventListener("pointerup", () => log.push("up"));
		handle.addEventListener("click", () => log.push("click"));

		try {
			await tui.start();
			tui.terminal.sendInput(sgrMove(1, 0));
			tui.terminal.sendInput(sgrPress(1, 0));
			tui.terminal.sendInput(sgrDrag(8, 0));
			assert.strictEqual(handle.hasPointerCapture(), true);

			tui.terminal.sendInput("\x1b[O");
			await tui.draw();

			assert.strictEqual(handle.hasPointerCapture(), false);
			assert.deepStrictEqual(log, ["lost:cap=false", "leave"]);
		} finally {
			tui.stop();
		}
	});
});
