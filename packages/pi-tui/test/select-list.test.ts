import { expect, describe, it } from "bun:test";
import { SelectList } from "../src/components/select-list.ts";
import { visibleWidth } from "../src/utils.ts";

const testTheme = {
	selectedPrefix: (text: string) => text,
	selectedText: (text: string) => text,
	description: (text: string) => text,
	scrollInfo: (text: string) => text,
	noMatch: (text: string) => text,
};

const visibleIndexOf = (line: string, text: string): number => {
	const index = line.indexOf(text);
	expect(index).not.toBe(-1);
	return visibleWidth(line.slice(0, index));
};

describe("SelectList", () => {
	it("normalizes multiline descriptions to single line", () => {
		const items = [
			{
				value: "test",
				label: "test",
				description: "Line one\nLine two\nLine three",
			},
		];

		const list = new SelectList(items, 5, testTheme);
		const rendered = list.render(100);

		expect(rendered.length > 0).toBeTruthy();
		expect(!rendered[0].includes("\n")).toBeTruthy();
		expect(rendered[0].includes("Line one Line two Line three")).toBeTruthy();
	});

	it("keeps descriptions aligned when the primary text is truncated", () => {
		const items = [
			{ value: "short", label: "short", description: "short description" },
			{
				value: "very-long-command-name-that-needs-truncation",
				label: "very-long-command-name-that-needs-truncation",
				description: "long description",
			},
		];

		const list = new SelectList(items, 5, testTheme);
		const rendered = list.render(80);

		expect(visibleIndexOf(rendered[0], "short description")).toBe(visibleIndexOf(rendered[1], "long description"));
	});

	it("uses the configured minimum primary column width", () => {
		const items = [
			{ value: "a", label: "a", description: "first" },
			{ value: "bb", label: "bb", description: "second" },
		];

		const list = new SelectList(items, 5, testTheme, {
			minPrimaryColumnWidth: 12,
			maxPrimaryColumnWidth: 20,
		});
		const rendered = list.render(80);

		expect(rendered[0].indexOf("first")).toBe(14);
		expect(rendered[1].indexOf("second")).toBe(14);
	});

	it("uses the configured maximum primary column width", () => {
		const items = [
			{
				value: "very-long-command-name-that-needs-truncation",
				label: "very-long-command-name-that-needs-truncation",
				description: "first",
			},
			{ value: "short", label: "short", description: "second" },
		];

		const list = new SelectList(items, 5, testTheme, {
			minPrimaryColumnWidth: 12,
			maxPrimaryColumnWidth: 20,
		});
		const rendered = list.render(80);

		expect(visibleIndexOf(rendered[0], "first")).toBe(22);
		expect(visibleIndexOf(rendered[1], "second")).toBe(22);
	});

	it("allows overriding primary truncation while preserving description alignment", () => {
		const items = [
			{
				value: "very-long-command-name-that-needs-truncation",
				label: "very-long-command-name-that-needs-truncation",
				description: "first",
			},
			{ value: "short", label: "short", description: "second" },
		];

		const list = new SelectList(items, 5, testTheme, {
			minPrimaryColumnWidth: 12,
			maxPrimaryColumnWidth: 12,
			truncatePrimary: ({ text, maxWidth }) => {
				if (text.length <= maxWidth) {
					return text;
				}

				return `${text.slice(0, Math.max(0, maxWidth - 1))}…`;
			},
		});
		const rendered = list.render(80);

		expect(rendered[0].includes("…")).toBeTruthy();
		expect(visibleIndexOf(rendered[0], "first")).toBe(visibleIndexOf(rendered[1], "second"));
	});

	it("keeps the selection in range when a click follows a filter change", () => {
		const items = Array.from({ length: 5 }, (_, index) => ({
			value: `item${index}`,
			label: `item${index}`,
		}));
		const list = new SelectList(items, 5, testTheme);
		const picked: string[] = [];
		list.onSelect = (item) => picked.push(item.value);

		// A press latches row 4, then the filter shrinks the list to one row.
		list.handleMouse({ type: "press", button: "left", x: 0, y: 4 } as never);
		list.setFilter("item0");
		list.handleMouse({ type: "click", button: "left", x: 0, y: 0 } as never);

		// The selection must name a row that exists: out of range it rendered no
		// marker, returned null from getSelectedItem and could not be recovered
		// with the arrow keys.
		expect(list.getSelectedItem()?.value).toBe("item0");
		expect(picked).toEqual(["item0"]);
		expect(list.render(80)[0]?.startsWith("→ ")).toBe(true);
	});

	it("clamps a click that would select a row the list no longer has", () => {
		const items = [
			{ value: "a", label: "a" },
			{ value: "b", label: "b" },
		];
		const list = new SelectList(items, 5, testTheme);
		const picked: string[] = [];
		list.onSelect = (item) => picked.push(item.value);

		list.handleMouse({ type: "press", button: "left", x: 0, y: 1 } as never);
		// Reached through a latched press whose row is gone: the click must not
		// leave the cursor pointing past the end of the list.
		(list as unknown as { mousePressedIndex: number }).mousePressedIndex = 9;
		list.handleMouse({ type: "click", button: "left", x: 0, y: 0 } as never);

		expect(list.getSelectedItem()?.value).toBe("b");
		expect(picked).toEqual(["b"]);
	});

	it("moves by one visible page with selection page keys (#7629)", () => {
		const listItems = Array.from({ length: 12 }, (_, index) => ({ value: `item-${index}`, label: `Item ${index}` }));
		const list = new SelectList(listItems, 5, testTheme);
		const selections: string[] = [];
		list.onSelectionChange = (item) => selections.push(item.value);

		for (const key of ["\x1b[6~", "\x1b[6~", "\x1b[6~", "\x1b[6~", "\x1b[5~"]) list.handleInput(key);

		expect(selections).toEqual(["item-5", "item-10", "item-11", "item-6"]);

		list.setFilter("no match");
		list.handleInput("\x1b[6~");
		expect(selections).toEqual(["item-5", "item-10", "item-11", "item-6"]);
	});
});
