import assert from "node:assert";
import { describe, it } from "node:test";
import { WheelAxisLock, WheelScrollAccelerator } from "../src/wheel-scroll.ts";

function scroll(accelerator: WheelScrollAccelerator, times: number[], direction: -1 | 1 = 1): number[] {
	return times.map((time) => accelerator.next(direction, time));
}

// #9758: fullscreen wheel scrolling was one line per notch on terminals that do not accelerate wheels.
describe("WheelScrollAccelerator", () => {
	it("uses fixed line counts regardless of timing", () => {
		const accelerator = new WheelScrollAccelerator(3, true);
		assert.deepStrictEqual(scroll(accelerator, [0, 10, 20, 1000]), [3, 3, 3, 3]);
		accelerator.setLines(0.5);
		assert.strictEqual(accelerator.next(1, 2000), 1);
	});

	it("keeps one line per event in auto mode when the terminal already accelerates", () => {
		const accelerator = new WheelScrollAccelerator("auto", false);
		assert.deepStrictEqual(scroll(accelerator, [0, 10, 20, 30]), [1, 1, 1, 1]);
	});

	it("scales auto mode with wheel velocity", () => {
		const accelerator = new WheelScrollAccelerator("auto", true);
		assert.deepStrictEqual(scroll(accelerator, [0, 150, 300, 450]), [1, 1, 1, 1]);
		assert.deepStrictEqual(scroll(accelerator, [1000, 1050, 1100, 1150]), [1, 2, 2, 2]);
		assert.deepStrictEqual(scroll(accelerator, [2000, 2020, 2040, 2060]), [1, 5, 5, 5]);
		assert.deepStrictEqual(scroll(accelerator, [3000, 3010, 3020, 3030]), [1, 6, 6, 6]);
	});

	it("does not accelerate bursts of events for a single notch", () => {
		const accelerator = new WheelScrollAccelerator("auto", true);
		assert.deepStrictEqual(scroll(accelerator, [0, 3, 6, 9]), [1, 1, 1, 1]);
	});

	it("resets acceleration on direction changes and pauses", () => {
		const accelerator = new WheelScrollAccelerator("auto", true);
		assert.deepStrictEqual(scroll(accelerator, [0, 20, 40]), [1, 5, 5]);
		assert.strictEqual(accelerator.next(-1, 60), 1);
		assert.deepStrictEqual(scroll(accelerator, [500, 520]), [1, 5]);
	});

	it("carries fractional lines between events", () => {
		const accelerator = new WheelScrollAccelerator("auto", true);
		assert.deepStrictEqual(scroll(accelerator, [0, 40, 80, 120, 160]), [1, 2, 3, 2, 3]);
	});
});

describe("WheelAxisLock", () => {
	it("takes the turns that go the way the first one of a run went, and decides again after over 200 ms", () => {
		const lock = new WheelAxisLock();
		const turns: [sideways: boolean, time: number][] = [
			[false, 0],
			[true, 10],
			[false, 20],
			[true, 210],
			[true, 221],
			[false, 300],
			[true, 400],
			[false, 640],
		];
		assert.deepStrictEqual(
			turns.map(([sideways, time]) => lock.accepts(sideways, time)),
			[true, false, true, false, true, false, true, true],
		);
	});
});
