import assert from "node:assert";
import { describe, it } from "node:test";
import { allocateStackSizes } from "../src/components/stack.ts";

describe("allocateStackSizes", () => {
	it("splits grow space equally across equal-weight items", () => {
		const two = [
			{ basis: 0, grow: 1 },
			{ basis: 0, grow: 1 },
		];
		assert.deepStrictEqual(allocateStackSizes(two, [0, 0], 120, 0), [60, 60]);

		const oddTwo = allocateStackSizes(two, [0, 0], 121, 0);
		assert.strictEqual(oddTwo[0]! + oddTwo[1]!, 121);
		assert.ok(Math.abs(oddTwo[0]! - oddTwo[1]!) <= 1);

		const three = [
			{ basis: 0, grow: 1 },
			{ basis: 0, grow: 1 },
			{ basis: 0, grow: 1 },
		];
		const splitThree = allocateStackSizes(three, [0, 0, 0], 100, 0);
		assert.strictEqual(
			splitThree.reduce((sum, size) => sum + size, 0),
			100,
		);
		assert.ok(Math.max(...splitThree) - Math.min(...splitThree) <= 1);
	});

	it("shrinks equal-weight items symmetrically without front-loading bias", () => {
		const two = [
			{ basis: 100, shrink: 1 },
			{ basis: 100, shrink: 1 },
		];
		assert.deepStrictEqual(allocateStackSizes(two, [100, 100], 120, 0), [60, 60]);

		const oddTwo = allocateStackSizes(two, [100, 100], 121, 0);
		assert.strictEqual(oddTwo[0]! + oddTwo[1]!, 121);
		assert.ok(Math.abs(oddTwo[0]! - oddTwo[1]!) <= 1);

		const three = [
			{ basis: 100, shrink: 1 },
			{ basis: 100, shrink: 1 },
			{ basis: 100, shrink: 1 },
		];
		const splitThree = allocateStackSizes(three, [100, 100, 100], 100, 0);
		assert.strictEqual(
			splitThree.reduce((sum, size) => sum + size, 0),
			100,
		);
		assert.ok(Math.max(...splitThree) - Math.min(...splitThree) <= 1);
	});

	it("allocates proportional weights and redistributes space past min/max caps", () => {
		assert.deepStrictEqual(
			allocateStackSizes(
				[
					{ basis: 0, grow: 1 },
					{ basis: 0, grow: 2 },
				],
				[0, 0],
				120,
				0,
			),
			[40, 80],
		);

		assert.deepStrictEqual(
			allocateStackSizes(
				[
					{ basis: 0, grow: 0.1 },
					{ basis: 0, grow: 0.2 },
					{ basis: 0, grow: 0.3 },
				],
				[0, 0, 0],
				60,
				0,
			),
			[10, 20, 30],
		);

		assert.deepStrictEqual(
			allocateStackSizes(
				[
					{ basis: 0, grow: 1, maxSize: 20 },
					{ basis: 0, grow: 1 },
				],
				[0, 0],
				100,
				0,
			),
			[20, 80],
		);

		assert.deepStrictEqual(
			allocateStackSizes(
				[
					{ basis: 0, grow: 1 },
					{ basis: 0, grow: 1, maxSize: 20 },
				],
				[0, 0],
				100,
				0,
			),
			[80, 20],
		);

		assert.deepStrictEqual(
			allocateStackSizes(
				[
					{ basis: 0, grow: 1 },
					{ basis: 0, grow: 1 },
					{ basis: 0, grow: 1, maxSize: 10 },
				],
				[0, 0, 0],
				100,
				0,
			),
			[45, 45, 10],
		);

		assert.deepStrictEqual(
			allocateStackSizes(
				[
					{ basis: 80, shrink: 1, minSize: 70 },
					{ basis: 80, shrink: 1 },
				],
				[80, 80],
				100,
				0,
			),
			[70, 30],
		);
	});
});
