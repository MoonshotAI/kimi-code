import { describe, expect, it } from "bun:test";
import {
	extractSegments,
	getGraphemeCellRange,
	sliceByColumn,
	sliceWithWidth,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "../src/utils.ts";

// CSI sequences whose final byte is outside the old m/G/K/H/J allowlist.
const CSI_SEQUENCES = ["\x1b[2A", "\x1b[?25l", "\x1b[0 q", "\x1b[?1049h", "\x1b[s", "\x1b[6n"];

describe("CSI sequences with a general final byte", () => {
	it("does not count the sequence as visible columns", () => {
		for (const seq of CSI_SEQUENCES) {
			expect(visibleWidth(`ab${seq}cd`)).toBe(4);
			expect(visibleWidth(seq)).toBe(0);
		}
	});

	it("keeps a fitting string intact when truncating", () => {
		for (const seq of CSI_SEQUENCES) {
			expect(truncateToWidth(`ab${seq}cd`, 4)).toBe(`ab${seq}cd`);
			expect(truncateToWidth(`ab${seq}cd`, 6, "...", true)).toBe(`ab${seq}cd  `);
		}
	});

	it("keeps truncated output inside the requested width", () => {
		for (const seq of CSI_SEQUENCES) {
			const truncated = truncateToWidth(`ab${seq}cdef`, 5);
			expect(visibleWidth(truncated)).toBeLessThanOrEqual(5);
			expect(truncated.startsWith("ab")).toBe(true);
			expect(truncated).toContain("...");
		}
	});

	it("slices by visible column without counting the sequence", () => {
		for (const seq of CSI_SEQUENCES) {
			expect(sliceByColumn(`ab${seq}cd`, 0, 4)).toBe(`ab${seq}cd`);
			expect(sliceByColumn(`ab${seq}cd`, 2, 2)).toBe(`${seq}cd`);
			expect(sliceWithWidth(`ab${seq}cd`, 0, 4).width).toBe(4);
			expect(sliceWithWidth(`ab${seq}cd`, 2, 2).width).toBe(2);
		}
	});

	it("maps columns to graphemes across the sequence", () => {
		for (const seq of CSI_SEQUENCES) {
			expect(getGraphemeCellRange(`ab${seq}cd`, 2)).toEqual({ start: 2, end: 3 });
			expect(getGraphemeCellRange(`ab${seq}cd`, 3)).toEqual({ start: 3, end: 4 });
		}
	});

	it("splits overlay segments on visible columns only", () => {
		for (const seq of CSI_SEQUENCES) {
			const segments = extractSegments(`ab${seq}cd`, 2, 2, 2);
			expect(segments.before).toBe("ab");
			expect(segments.beforeWidth).toBe(2);
			expect(segments.after).toBe("cd");
			expect(segments.afterWidth).toBe(2);
		}
	});

	it("wraps on visible width only", () => {
		for (const seq of CSI_SEQUENCES) {
			expect(wrapTextWithAnsi(`ab${seq}cd`, 4)).toEqual([`ab${seq}cd`]);
			const wrapped = wrapTextWithAnsi(`ab${seq}cdef`, 4);
			expect(wrapped.length).toBeGreaterThan(1);
			for (const line of wrapped) {
				expect(visibleWidth(line)).toBeLessThanOrEqual(4);
			}
		}
	});

	it("still treats an unterminated CSI prefix as plain text", () => {
		expect(visibleWidth("\x1b[31")).toBe(3);
		expect(visibleWidth("\x1b[2")).toBe(2);
	});
});
