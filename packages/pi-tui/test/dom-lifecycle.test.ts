import assert from "node:assert";
import { describe, it } from "node:test";
import { VStack } from "../src/components/v-stack.ts";
import { DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { TuiDocument } from "../src/dom/document.ts";
import { Box, type Element } from "../src/dom/element.ts";
import { Span, TextBlock } from "../src/dom/text.ts";
import { collectCallbackErrors } from "./callback-errors.ts";
import { TestTui } from "./test-tui.ts";

/** Records what it is told in a log that several share. */
class Probe extends Box {
	readonly name: string;
	readonly log: string[];

	constructor(name: string, log: string[], ...children: Box[]) {
		super();
		this.name = name;
		this.log = log;
		this.append(...children);
	}

	override connectedCallback(): void {
		this.log.push(`+${this.name}`);
	}

	override disconnectedCallback(): void {
		this.log.push(`-${this.name}`);
	}
}

class SpanProbe extends Span {
	readonly log: string[];

	constructor(text: string, log: string[]) {
		super(text);
		this.log = log;
	}

	override connectedCallback(): void {
		this.log.push(`+${this.textContent}`);
	}

	override disconnectedCallback(): void {
		this.log.push(`-${this.textContent}`);
	}
}

class Panel implements DomComponent {
	readonly element: Box;

	constructor(element: Box) {
		this.element = element;
	}

	[DOM_ELEMENT](): Box {
		return this.element;
	}

	render(): readonly string[] {
		return [];
	}

	invalidate(): void {}
}

function createDocument(): TuiDocument {
	return new TuiDocument({ requestRender: () => {} });
}

function take(log: string[]): string {
	return log.splice(0).join(" ");
}

describe("connectedCallback and disconnectedCallback", () => {
	it("call an element and all in it, parents first, once it enters or leaves a document", () => {
		const log: string[] = [];
		const document = createDocument();
		const tree = new Probe("a", log, new Probe("b", log, new Probe("c", log)), new Probe("d", log));
		assert.strictEqual(take(log), "");

		document.root.append(tree);
		assert.strictEqual(take(log), "+a +b +c +d");
		tree.remove();
		assert.strictEqual(take(log), "-a -b -c -d");
		new Box().append(tree);
		assert.strictEqual(take(log), "");
	});

	it("run after the change, with the element in its place", () => {
		const document = createDocument();
		const seen: unknown[] = [];
		class Look extends Box {
			override connectedCallback(): void {
				seen.push([this.isConnected, this.parentElement === document.root, document.root.children.length]);
			}
			override disconnectedCallback(): void {
				seen.push([this.isConnected, this.parentElement, document.root.children.length]);
			}
		}
		const first = new Look();
		const second = new Look();
		document.root.append(first, second);
		first.remove();
		assert.deepStrictEqual(seen, [
			[true, true, 2],
			[true, true, 2],
			[false, null, 1],
		]);
	});

	it("tell an element that moves within a document that it left before that it entered", () => {
		const log: string[] = [];
		const document = createDocument();
		const moved = new Probe("a", log, new Probe("b", log));
		const target = new Probe("t", log);
		document.root.append(moved, target);
		take(log);

		target.append(moved);
		assert.strictEqual(take(log), "-a +a -b +b");
		document.root.insertBefore(moved, target);
		assert.strictEqual(take(log), "-a +a -b +b");
	});

	it("follow every method that changes the tree", () => {
		const log: string[] = [];
		const document = createDocument();
		const [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map((name) => new Probe(name, log)) as [
			Probe,
			Probe,
			Probe,
			Probe,
			Probe,
		];
		document.root.prepend(a);
		a.after(b);
		a.before(c);
		assert.strictEqual(take(log), "+a +b +c");
		b.replaceWith(d);
		assert.strictEqual(take(log), "-b +d");
		document.root.replaceChildren(e);
		assert.strictEqual(take(log), "-c -a -d +e");
	});

	it("follow replaceChildren() in the order of Chrome 159", () => {
		type Name = "o1" | "g" | "o2" | "c1" | "c2";
		const cases: readonly (readonly [elements: readonly Name[], expected: string, children: string])[] = [
			[["c1"], "-o1 -g -o2 -c1 +c1", "c1"],
			[["c1", "c2"], "-c1 +c1 -c2 +c2 -o1 -g -o2", "c1 c2"],
			[["o1"], "-o1 +o1 -g +g -o2", "o1"],
			[["o2", "o1"], "-o2 +o2 -o1 +o1 -g +g", "o2 o1"],
			[["o2", "c1"], "-o2 +o2 -c1 +c1 -o1 -g", "o2 c1"],
			[["c1", "c1"], "-c1 +c1 -o1 -g -o2", "c1"],
			[["g"], "-o1 -g +g -o2", "g"],
		];
		for (const [names, expected, children] of cases) {
			const log: string[] = [];
			const document = createDocument();
			const g = new Probe("g", log);
			const elements = {
				o1: new Probe("o1", log, g),
				g,
				o2: new Probe("o2", log),
				c1: new Probe("c1", log),
				c2: new Probe("c2", log),
			};
			const box = new Box();
			const other = new Box();
			box.append(elements.o1, elements.o2);
			other.append(elements.c1, elements.c2);
			document.root.append(box, other);
			take(log);
			box.replaceChildren(...names.map((name) => elements[name]));
			const now = box.children.map((child) => (child as Probe).name).join(" ");
			assert.deepStrictEqual([take(log), now], [expected, children], names.join());
		}
	});

	it("call a Span in a block of text", () => {
		const log: string[] = [];
		const document = createDocument();
		const block = new TextBlock("text ");
		const span = new SpanProbe("one", log);
		block.append(span);
		document.root.append(block);
		assert.strictEqual(take(log), "+one");
		const other = new SpanProbe("two", log);
		block.append(other);
		assert.strictEqual(take(log), "+two");
		span.remove();
		assert.strictEqual(take(log), "-one");
		block.remove();
		assert.strictEqual(take(log), "-two");
	});

	it("let a callback change the tree", () => {
		const log: string[] = [];
		const document = createDocument();
		class Filler extends Probe {
			override connectedCallback(): void {
				super.connectedCallback();
				if (this.children.length === 0) this.append(new Probe(`${this.name}.child`, log));
			}
		}
		class Leaver extends Probe {
			override connectedCallback(): void {
				super.connectedCallback();
				this.remove();
			}
		}
		document.root.append(new Filler("a", log), new Leaver("b", log), new Probe("c", log));
		assert.strictEqual(take(log), "+a +a.child +b -b +c");
		assert.strictEqual(document.root.children.length, 2);
	});

	it("go on after one that throws, and report each error", (t) => {
		const messages = collectCallbackErrors(t);
		const log: string[] = [];
		const document = createDocument();
		class Broken extends Probe {
			override connectedCallback(): void {
				throw new Error("connect failed");
			}
			override disconnectedCallback(): void {
				throw new Error("disconnect failed");
			}
		}
		const tree = new Broken("a", log, new Probe("b", log));
		document.root.append(tree, new Probe("c", log));
		tree.remove();
		assert.strictEqual(take(log), "+b +c -b");
		assert.deepStrictEqual(messages, ["connect failed", "disconnect failed"]);
		assert.strictEqual(tree.isConnected, false);
	});

	it("do not call for a Dialog that opens or closes", () => {
		const log: string[] = [];
		const document = createDocument();
		const dialog = new Dialog();
		dialog.append(new Probe("a", log));
		document.root.append(dialog);
		assert.strictEqual(take(log), "+a");
		dialog.showModal();
		dialog.close();
		assert.strictEqual(take(log), "");
	});

	it("follow the components a screen shows, and leave alone those that stay", async () => {
		const log: string[] = [];
		const tui = new TestTui(20, 5);
		const first = new Panel(new Probe("a", log));
		const second = new Panel(new Probe("b", log));
		const show = (...panels: Panel[]): void => tui.host.setLayoutRoot(new VStack(panels));
		await tui.start();
		try {
			show(first);
			await tui.draw();
			assert.strictEqual(take(log), "+a");
			show(first, second);
			await tui.draw();
			assert.strictEqual(take(log), "+b");
			await tui.draw();
			assert.strictEqual(take(log), "");
			show(second);
			await tui.draw();
			assert.strictEqual(take(log), "-a");
		} finally {
			tui.stop();
		}
	});
});

describe("ownerDocument", () => {
	it("is the document the element is in", () => {
		const document = createDocument();
		const block = new TextBlock();
		const span = new Span("text");
		block.append(span);
		assert.strictEqual(block.ownerDocument, null);
		document.root.append(block);
		for (const element of [document.root, block, span]) {
			assert.strictEqual(element.ownerDocument, document);
		}
		block.remove();
		assert.strictEqual(span.ownerDocument, null);
	});

	it("is the document of the last screen started that still runs, for an element out of every document", async () => {
		const loose = new Box();
		const first = new TestTui(20, 5);
		const second = new TestTui(20, 5);
		assert.strictEqual(loose.ownerDocument, null);
		await first.start();
		try {
			assert.strictEqual(loose.ownerDocument, first.document);
			await second.start();
			assert.strictEqual(loose.ownerDocument, second.document);
			first.document.root.append(loose);
			assert.strictEqual(loose.ownerDocument, first.document);
			loose.remove();
			second.stop();
			assert.strictEqual(loose.ownerDocument, first.document);
		} finally {
			first.stop();
		}
		assert.strictEqual(loose.ownerDocument, null);
	});
});

describe("prepend, before, after and replaceWith", () => {
	function family(...names: string[]) {
		const parent = new Box();
		const byName = new Map(names.map((name) => [name, new Box()]));
		const nameOf = (element: Element): string => [...byName].find(([, box]) => box === element)?.[0] ?? "?";
		parent.append(...byName.values());
		return {
			parent,
			get: (name: string): Box => {
				if (!byName.has(name)) byName.set(name, new Box());
				return byName.get(name)!;
			},
			order: () => parent.children.map(nameOf).join(""),
		};
	}

	it("put the elements in their order", () => {
		const { parent, get, order } = family("a", "b");
		parent.prepend(get("x"), get("y"));
		assert.strictEqual(order(), "xyab");
		get("a").before(get("p"), get("q"));
		assert.strictEqual(order(), "xypqab");
		get("a").after(get("r"), get("s"));
		assert.strictEqual(order(), "xypqarsb");
		get("a").replaceWith(get("m"), get("n"));
		assert.strictEqual(order(), "xypqmnrsb");
		assert.strictEqual(get("a").parentElement, null);
	});

	it("take the element itself and its siblings among the elements", () => {
		const cases: readonly [string, (get: (name: string) => Box, parent: Box) => void][] = [
			["bacd", (get) => get("a").before(get("b"), get("a"))],
			["abcd", (get) => get("b").before(get("a"))],
			["abcd", (get) => get("b").before(get("b"))],
			["acbd", (get) => get("b").before(get("c"))],
			["acbd", (get) => get("b").after(get("c"), get("b"))],
			["abcd", (get) => get("b").after(get("c"))],
			["bacd", (get) => get("b").after(get("a"))],
			["cabd", (get) => get("a").before(get("c"))],
			["acbd", (get) => get("b").replaceWith(get("c"), get("b"))],
			["acd", (get) => get("b").replaceWith(get("c"))],
			["abcd", (get) => get("b").replaceWith(get("b"))],
			["acd", (get) => get("b").replaceWith()],
			["dabc", (get, parent) => parent.prepend(get("d"))],
			["abcd", (get, parent) => parent.prepend(get("a"), get("b"))],
			["bcad", (get, parent) => parent.prepend(get("a"), get("b"), get("c"), get("a"))],
		];
		for (const [index, [expected, change]] of cases.entries()) {
			const { parent, get, order } = family("a", "b", "c", "d");
			change(get, parent);
			assert.strictEqual(order(), expected, `case ${index}`);
			for (const child of parent.children) assert.strictEqual(child.parentElement, parent);
		}
	});

	it("do nothing on an element without a parent, and throw on the root of a document", () => {
		const loose = new Box();
		const other = new Box();
		const holder = new Box();
		holder.append(other);
		loose.before(other);
		loose.after(other);
		loose.replaceWith(other);
		assert.strictEqual(other.parentElement, holder);

		const { root } = createDocument();
		assert.throws(() => root.before(other), /document root/);
		assert.throws(() => root.after(other), /document root/);
		assert.throws(() => root.replaceWith(other), /document root/);
		assert.strictEqual(other.parentElement, holder);
	});

	it("change nothing when one of the elements cannot go there", () => {
		const { parent, get, order } = family("a", "b");
		const outer = new Box();
		outer.append(parent);
		for (const change of [
			() => get("a").before(get("b"), outer),
			() => get("a").after(get("b"), outer),
			() => get("a").replaceWith(get("b"), outer),
			() => parent.prepend(get("b"), outer),
		]) {
			assert.throws(change, /into itself or its descendants/);
			assert.strictEqual(order(), "ab");
		}
	});

	it("take spans and strings on a Span", () => {
		const block = new TextBlock("a");
		const span = new Span("b");
		block.append(span, "c");
		span.before("1", new Span("2"));
		span.after(new Span("3"), "4");
		assert.strictEqual(block.textContent, "a12b34c");
		span.replaceWith("5");
		assert.strictEqual(block.textContent, "a12534c");
	});
});
