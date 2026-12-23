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
	it("suppresses stray sideways drift during vertical scrolling at both fast and medium cadences", () => {
		const lock = new WheelAxisLock();
		const medium: [sideways: boolean, time: number][] = [
			[false, 0],
			[false, 80],
			[true, 160],
			[false, 240],
			[true, 320],
			[false, 400],
			[true, 480],
			[false, 560],
			[true, 640],
			[false, 720],
		];
		assert.deepStrictEqual(
			medium.map(([sideways, time]) => lock.accepts(sideways, time)),
			[true, true, false, true, false, true, false, true, false, true],
		);

		const fast: [sideways: boolean, time: number][] = [
			[false, 1000],
			[false, 1016],
			[true, 1032],
			[false, 1048],
			[true, 1064],
			[true, 1080],
			[false, 1096],
		];
		assert.deepStrictEqual(
			fast.map(([sideways, time]) => lock.accepts(sideways, time)),
			[true, true, false, true, false, false, true],
		);
	});

	it("recovers on the second vertical turn when a vertical swipe starts with a leading sideways packet", () => {
		const lock = new WheelAxisLock();
		const turns: [sideways: boolean, time: number][] = [
			[true, 0],
			[false, 16],
			[false, 32],
			[true, 48],
			[false, 64],
		];
		assert.deepStrictEqual(
			turns.map(([sideways, time]) => lock.accepts(sideways, time)),
			[true, false, true, false, true],
		);
	});

	it("absorbs an isolated vertical wobble in bounds or at an edge, and switches on sustained vertical turns", () => {
		const lock = new WheelAxisLock();
		let now = 0;
		for (let step = 0; step < 10; step++) {
			now += 16;
			assert.strictEqual(lock.accepts(true, now), true);
		}
		assert.strictEqual(lock.accepts(false, (now += 16)), false);
		assert.strictEqual(lock.accepts(true, (now += 16)), true);

		now += 250;
		for (let step = 0; step < 10; step++) {
			now += 16;
			assert.strictEqual(lock.accepts(true, now), true);
		}
		assert.strictEqual(lock.accepts(false, (now += 16)), false);
		assert.strictEqual(lock.accepts(false, (now += 16)), false);
		assert.strictEqual(lock.accepts(false, (now += 16)), true);
		assert.strictEqual(lock.accepts(true, (now += 16)), false);
		assert.strictEqual(lock.accepts(false, (now += 16)), true);

		now += 250;
		for (let step = 0; step < 10; step++) {
			now += 16;
			const canMove = step < 5;
			assert.strictEqual(lock.accepts(true, now, true, canMove), canMove);
		}
		assert.strictEqual(lock.accepts(false, (now += 16), true, true), false);
		assert.strictEqual(lock.accepts(false, (now += 16), true, true), true);
	});

	it("switches from vertical scrolling to a fast sideways pan within ~50 ms, and immediately after over 200 ms", () => {
		const lock = new WheelAxisLock();
		let now = 0;
		for (let step = 0; step < 10; step++) {
			now += 16;
			assert.strictEqual(lock.accepts(false, now), true);
		}
		now += 50;
		const sidewaysSwitch = Array.from({ length: 9 }, () => {
			now += 8;
			return lock.accepts(true, now);
		});
		assert.deepStrictEqual(sidewaysSwitch, [false, false, false, false, false, false, true, true, true]);

		assert.strictEqual(lock.accepts(false, (now += 250)), true);
		assert.strictEqual(lock.accepts(true, (now += 201)), true);
	});

	it("preserves vertical momentum before a sideways view slides under the pointer, and holds edge latch across fast angled swipes", () => {
		const lock = new WheelAxisLock();
		let now = 0;
		assert.strictEqual(lock.accepts(false, (now += 16), false, true), true);
		assert.strictEqual(lock.accepts(true, (now += 16), false, false), false);
		assert.strictEqual(lock.accepts(false, (now += 16), false, true), true);
		assert.strictEqual(lock.accepts(true, (now += 16), true, true), false);
		assert.strictEqual(lock.accepts(true, (now += 16), true, true), false);
		assert.strictEqual(lock.accepts(false, (now += 16), true, false), true);

		now += 250;
		assert.strictEqual(lock.accepts(false, (now += 80), true, true), true);
		assert.strictEqual(lock.accepts(true, (now += 80), true, false), false);
		assert.strictEqual(lock.accepts(false, (now += 80), true, true), true);

		now += 250;
		for (let cycle = 0; cycle < 6; cycle++) {
			for (let col = 0; col < 5; col++) {
				assert.strictEqual(lock.accepts(true, (now += 12), true, false), false);
			}
			assert.strictEqual(lock.accepts(false, (now += 4), true, true), false);
		}
	});
});
