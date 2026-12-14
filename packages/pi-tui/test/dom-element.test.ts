import assert from "node:assert";
import { describe, it } from "node:test";
import { TuiDocument } from "../src/dom/document.ts";
import { Box, type Element, ScrollView } from "../src/dom/element.ts";

function createDocument() {
	const host = {
		renderRequests: 0,
		requestRender: () => {
			host.renderRequests++;
		},
	};
	return { document: new TuiDocument(host), host };
}

const labels = new Map<Element, string>();

function labeled(name: string): Box {
	const box = new Box();
	labels.set(box, name);
	return box;
}

function names(elements: readonly Element[]): string[] {
	return elements.map((element) => labels.get(element) ?? "?");
}

describe("dom elements", () => {
	it("moves an appended element out of its previous parent", () => {
		const [first, second, child] = [labeled("first"), labeled("second"), labeled("child")];
		first.append(child);
		second.append(child);

		assert.deepStrictEqual(names(first.children), []);
		assert.deepStrictEqual(names(second.children), ["child"]);
		assert.strictEqual(child.parent, second);
	});

	it("inserts before the reference child, or last when there is none", () => {
		const [box, a, b, c] = [labeled("box"), labeled("a"), labeled("b"), labeled("c")];
		box.append(a, b);

		box.insertBefore(c, a);
		assert.deepStrictEqual(names(box.children), ["c", "a", "b"]);
		box.insertBefore(a, null);
		assert.deepStrictEqual(names(box.children), ["c", "b", "a"]);
		box.insertBefore(b, b);
		assert.deepStrictEqual(names(box.children), ["c", "b", "a"]);
		assert.throws(() => box.insertBefore(new Box(), new Box()));
		assert.deepStrictEqual(names(box.children), ["c", "b", "a"]);
	});

	it("replaces every child, keeping the ones passed in again", () => {
		const [box, other] = [labeled("box"), labeled("other")];
		const [a, b, c, d] = [labeled("a"), labeled("b"), labeled("c"), labeled("d")];
		box.append(a, b);
		other.append(c);

		box.replaceChildren(b, c, d);
		assert.deepStrictEqual(names(box.children), ["b", "c", "d"]);
		assert.strictEqual(a.parent, null);
		assert.deepStrictEqual(names(other.children), []);
		assert.strictEqual(c.parent, box);

		box.replaceChildren();
		assert.deepStrictEqual(names(box.children), []);
		assert.strictEqual(b.parent, null);
	});

	it("removes an element from its parent, and does nothing for an element without one", () => {
		const [box, child] = [labeled("box"), labeled("child")];
		box.append(child);

		child.remove();
		assert.deepStrictEqual(names(box.children), []);
		assert.strictEqual(child.parent, null);
		child.remove();
		assert.strictEqual(child.parent, null);
	});

	it("is connected while it is the root of a document or inside one", () => {
		const { document } = createDocument();
		const [outer, inner] = [labeled("outer"), labeled("inner")];
		outer.append(inner);
		assert.strictEqual(document.root.isConnected, true);
		assert.strictEqual(inner.isConnected, false);

		document.root.append(outer);
		assert.strictEqual(inner.isConnected, true);

		outer.remove();
		assert.strictEqual(outer.isConnected, false);
		assert.strictEqual(inner.isConnected, false);
	});

	it("refuses to move the root or to put an element inside itself, leaving the tree as it was", () => {
		const { document } = createDocument();
		const [outer, inner, detached] = [labeled("outer"), labeled("inner"), labeled("detached")];
		outer.append(inner);
		document.root.append(outer);

		assert.throws(() => document.root.remove());
		assert.throws(() => detached.append(document.root));
		assert.throws(() => outer.append(outer));
		assert.throws(() => inner.append(outer));
		assert.throws(() => inner.replaceChildren(new Box(), outer));
		assert.deepStrictEqual(names(document.root.children), ["outer"]);
		assert.deepStrictEqual(names(outer.children), ["inner"]);
		assert.deepStrictEqual(names(inner.children), []);
		assert.deepStrictEqual(names(detached.children), []);
		assert.strictEqual(document.root.parent, null);
	});

	it("requests a render for changes to connected elements only", () => {
		const { document, host } = createDocument();
		const box = new Box();
		const view = new ScrollView();
		const child = new Box();
		box.append(view);
		box.style.gap = 1;
		box.hidden = true;
		view.scrollTop = 3;
		view.append(child);
		child.remove();
		assert.strictEqual(host.renderRequests, 0);

		const changes: [string, () => void][] = [
			["connect", () => document.root.append(box)],
			["write a style", () => (box.style.gap = 2)],
			["delete a style", () => delete box.style.gap],
			["show", () => (box.hidden = false)],
			["scroll", () => (view.scrollTop = 4)],
			["append", () => view.append(child)],
			["insert", () => view.insertBefore(new Box(), child)],
			["replace children", () => view.replaceChildren(child)],
			["move out of the document", () => new Box().append(child)],
			["remove", () => view.remove()],
		];
		for (const [name, change] of changes) {
			const before = host.renderRequests;
			change();
			assert.ok(host.renderRequests > before, name);
		}

		document.root.append(view);
		const before = host.renderRequests;
		box.style.gap = undefined;
		box.hidden = false;
		view.scrollTop = 4;
		assert.strictEqual(host.renderRequests, before);
	});
});
