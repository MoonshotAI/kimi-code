import { describe, expect, it } from "bun:test";
import { Box } from "../src/components/box.ts";
import { Spacer } from "../src/components/spacer.ts";
import { Text } from "../src/components/text.ts";
import { type Component, Container, type TuiMouseEvent } from "../src/tui.ts";

function wheelAt(y: number, width: number, height: number): TuiMouseEvent {
	return {
		type: "wheel",
		button: "none",
		x: 0,
		y,
		screenX: 0,
		screenY: y,
		width,
		height,
		shift: false,
		alt: false,
		ctrl: false,
		wheelDelta: 1,
	};
}

describe("container output reuse", () => {
	it("returns the same lines while children are unchanged", () => {
		const text = new Text("hello", 0, 0);
		const inner = new Container();
		inner.addChild(text);
		inner.addChild(new Spacer(1));
		const outer = new Container();
		outer.addChild(inner);

		const first = outer.render(20);
		expect(outer.render(20)).toBe(first);

		text.setText("changed");
		const changed = outer.render(20);
		expect(changed).not.toBe(first);
		expect(changed.map((line) => line.trimEnd())).toEqual(["changed", ""]);
		expect(first.map((line) => line.trimEnd())).toEqual(["hello", ""]);
	});

	it("re-renders when children are added or the width changes", () => {
		const container = new Container();
		container.addChild(new Text("a", 0, 0));
		const first = container.render(20);
		container.addChild(new Text("b", 0, 0));
		expect(container.render(20).map((line) => line.trimEnd())).toEqual(["a", "b"]);
		expect(container.render(10)).not.toBe(first);
	});

	it("reuses box output while its children are unchanged", () => {
		const text = new Text("boxed", 0, 0);
		const box = new Box({ padding: { left: 1, right: 1 } });
		box.addChild(text);
		const first = box.render(20);
		expect(box.render(20)).toBe(first);
		text.setText("next");
		expect(box.render(20)).not.toBe(first);
	});

	it("renders single and rounded box borders, titles, partial sides, and empty frames", () => {
		const box = new Box({
			border: { top: true, left: true, right: true },
			borderStyle: "rounded",
			title: " BTW ",
			padding: { left: 1, right: 1 },
		});
		expect(box.render(10)).toEqual(["╭ BTW ───╮"]);

		const child = new Text("hi", 0, 0);
		box.addChild(child);
		expect(box.render(10)).toEqual(["╭ BTW ───╮", "│ hi     │"]);

		box.setTitle(" NEXT ");
		expect(box.render(10)).toEqual(["╭ NEXT ──╮", "│ hi     │"]);
	});

	it("dispatches mouse events by the rendered child heights", () => {
		const hits: string[] = [];
		const target = (name: string, lines: number): Component => ({
			render: () => Array.from({ length: lines }, () => name),
			invalidate: () => {},
			handleMouse: () => {
				hits.push(name);
				return { handled: true };
			},
		});
		const container = new Container();
		container.addChild(target("first", 2));
		container.addChild(target("second", 1));
		container.render(20);
		container.handleMouse(wheelAt(2, 20, 3));
		container.handleMouse(wheelAt(1, 20, 3));
		expect(hits).toEqual(["second", "first"]);
	});
});
