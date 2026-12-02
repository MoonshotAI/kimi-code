import { describe, expect, it } from "bun:test";
import { getGraphemeCellRange, sliceWithWidth } from "../src/utils.ts";

describe("grapheme slicing", () => {
	it("slices box drawing, arrows and CJK by cell", () => {
		const line = "│ a → 中文 ✓ │";
		expect(sliceWithWidth(line, 0, 6, true)).toEqual({ text: "│ a → ", width: 6 });
		expect(sliceWithWidth(line, 6, 4, true)).toEqual({ text: "中文", width: 4 });
		expect(sliceWithWidth(line, 7, 3, true)).toEqual({ text: "文", width: 2 });
		expect(getGraphemeCellRange(line, 7)).toEqual({ start: 6, end: 8 });
	});

	it("keeps clusters that join standalone characters", () => {
		const family = "x👨\u200d❤y";
		expect(sliceWithWidth(family, 1, 2, true).text).toBe("👨\u200d❤");
		const accented = "→e\u0301→";
		expect(sliceWithWidth(accented, 1, 1, true)).toEqual({ text: "e\u0301", width: 1 });
		expect(getGraphemeCellRange(accented, 2)).toEqual({ start: 2, end: 3 });
	});
});
