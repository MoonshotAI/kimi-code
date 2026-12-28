import assert from "node:assert";
import { describe, it } from "node:test";
import { ScrollView as LegacyScrollView } from "../src/components/scroll-view.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { type Element, ScrollView } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { TextBlock } from "../src/dom/text.ts";
import { withoutScrollbars } from "./dom-scroll-bars.ts";
import { TestTui } from "./test-tui.ts";

function createDocument(columns: number, rows: number) {
	const document = new TuiDocument({ requestRender: () => {} });
	const frame = (): string[] => {
		layoutDocument(document, columns, rows);
		const buffer = new CellBuffer(columns, rows);
		paintDocument(document, buffer);
		return Array.from({ length: rows }, (_, row) => buffer.rowText(row).trimEnd());
	};
	return { document, frame };
}

function scrollView(lines: number): ScrollView {
	const view = new ScrollView();
	Object.assign(view.style, { height: 2 });
	withoutScrollbars(view);
	for (let line = 1; line <= lines; line++) view.append(new TextBlock(`line ${line}`));
	return view;
}

describe("scroll events", () => {
	it("are sent by a ScrollView once the layout scrolled it, to capture listeners on the way, without bubbling", () => {
		const { document, frame } = createDocument(10, 4);
		const view = scrollView(5);
		document.root.append(view);
		const heard: string[] = [];
		view.addEventListener("scroll", (event) => heard.push(`view ${event.target === view} ${view.scrollTop}`));
		document.root.addEventListener("scroll", () => heard.push("root"));
		document.root.addEventListener("scroll", (event) => heard.push(`root capture ${event.target === view}`), {
			capture: true,
		});
		frame();
		assert.deepStrictEqual(heard, []);

		view.scrollTop = 2;
		assert.deepStrictEqual(heard, []);
		layoutDocument(document, 10, 4);
		assert.deepStrictEqual(heard, ["root capture true", "view true 2"]);
		frame();
		assert.deepStrictEqual(heard, ["root capture true", "view true 2"]);
	});

	it("paint in the frame what their listeners change", () => {
		const { document, frame } = createDocument(10, 3);
		const view = scrollView(5);
		const status = new TextBlock("top 0");
		document.root.append(view, status);
		view.addEventListener("scroll", () => {
			status.textContent = `top ${view.scrollTop}`;
		});
		assert.deepStrictEqual(frame(), ["line 1", "line 2", "top 0"]);
		view.scrollTop = 3;
		assert.deepStrictEqual(frame(), ["line 4", "line 5", "top 3"]);
	});

	it("leave a view that their listeners scroll again to the next frame", () => {
		const requests: string[] = [];
		const document = new TuiDocument({ requestRender: () => requests.push("render") });
		const view = scrollView(5);
		document.root.append(view);
		const tops: number[] = [];
		view.addEventListener("scroll", () => {
			tops.push(view.scrollTop);
			if (view.scrollTop === 3) view.scrollTop = 1;
		});
		layoutDocument(document, 10, 4);
		view.scrollTop = 3;
		requests.length = 0;
		layoutDocument(document, 10, 4);
		assert.deepStrictEqual(tops, [3]);
		assert.strictEqual(view.scrollTop, 1);
		assert.ok(requests.length > 0);
		layoutDocument(document, 10, 4);
		assert.deepStrictEqual(tops, [3, 1]);
	});

	it("are sent when content that shrinks moves the view, and not when nothing moves it", () => {
		const { document, frame } = createDocument(10, 4);
		const view = scrollView(5);
		document.root.append(view);
		view.scrollTop = 3;
		frame();
		const tops: number[] = [];
		view.addEventListener("scroll", () => tops.push(view.scrollTop));
		view.append(new TextBlock("line 6"));
		frame();
		assert.deepStrictEqual(tops, []);
		for (const child of view.children.slice(2)) child.remove();
		frame();
		assert.deepStrictEqual(tops, [0]);
	});

	it("are sent by the element of a legacy scroll view whenever its scrollTop changes, as it follows its end or is scrolled", async () => {
		let lines = ["one", "two", "three"];
		const content = { render: () => lines, invalidate: () => {} };
		const view = new LegacyScrollView(content, { follow: "end", primary: true, scrollbar: "hidden" });
		const tui = new TestTui(10, 2);
		try {
			tui.host.setLayoutRoot(view);
			const targets: Element[] = [];
			const tops: number[] = [];
			tui.document.root.addEventListener(
				"scroll",
				(event) => {
					targets.push(event.target);
					tops.push((event.target as ScrollView).scrollTop);
				},
				{ capture: true },
			);
			await tui.start();
			await tui.draw();
			assert.deepStrictEqual(tops, [1]);
			const element = targets[0]!;
			assert.ok(element instanceof ScrollView);

			view.scrollTo(0);
			await tui.draw();
			await tui.draw();
			assert.deepStrictEqual(tops, [1, 0]);

			lines = ["one", "two", "three", "four"];
			view.invalidate();
			view.scrollToEnd();
			await tui.draw();
			assert.deepStrictEqual(tops, [1, 0, 2]);
			assert.ok(targets.every((target) => target === element));
		} finally {
			tui.stop();
		}
	});
});
