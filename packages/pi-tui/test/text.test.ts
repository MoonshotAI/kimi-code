import { describe, expect, it } from "bun:test";
import { Text } from "../src/components/text.ts";

describe("Text", () => {
	it("keeps its wrapped lines when the same text is set again", () => {
		const text = new Text("hello world", 0, 0);
		const lines = text.render(5);
		text.setText("hello world");
		expect(text.render(5)).toBe(lines);
	});
});
