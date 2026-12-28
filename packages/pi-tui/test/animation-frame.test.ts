import assert from "node:assert";
import { describe, it } from "node:test";
import {
	type AnimationClock,
	AnimationFrameScheduler,
	type AnimationFrameSource,
	startAnimationFrames,
	stopAnimationFrames,
} from "../src/animation-frame.ts";
import { VStack } from "../src/components/v-stack.ts";
import { Box, DOM_ELEMENT, type DomComponent, ScrollView, TextBlock } from "../src/dom/index.ts";
import { TestTui } from "./test-tui.ts";

function manualClock() {
	let time = 0;
	const timers: { at: number; callback: () => void }[] = [];
	const clock: AnimationClock = {
		now: () => time,
		setTimeout: (callback, delayMs) => {
			const timer = { at: time + delayMs, callback };
			timers.push(timer);
			return timer;
		},
		clearTimeout: (handle) => {
			const index = timers.indexOf(handle as (typeof timers)[number]);
			if (index >= 0) timers.splice(index, 1);
		},
	};
	return {
		clock,
		timers,
		/** Moves the time without firing timers, as while the event loop is busy. */
		pass: (ms: number) => {
			time += ms;
		},
		fire: () => {
			for (const timer of timers.splice(0)) timer.callback();
		},
	};
}

/** A source that hands out frames when it is told to. */
function manualSource() {
	const requests = new Map<number, (time: number) => void>();
	let next = 100;
	const source: AnimationFrameSource = {
		requestAnimationFrame: (callback) => {
			requests.set(++next, callback);
			return next;
		},
		cancelAnimationFrame: (handle) => void requests.delete(handle),
	};
	return {
		source,
		requests,
		frame: (time: number) => {
			const due = [...requests.values()];
			requests.clear();
			for (const callback of due) callback(time);
		},
	};
}

class Panel implements DomComponent {
	readonly box = new Box();

	[DOM_ELEMENT](): Box {
		return this.box;
	}

	render(): readonly string[] {
		return [];
	}

	invalidate(): void {}
}

describe("AnimationFrameScheduler.runDueFrame", () => {
	it("runs a frame that is due once, and leaves one that is not", () => {
		const { clock, timers, pass, fire } = manualClock();
		const scheduler = new AnimationFrameScheduler(clock);
		const times: number[] = [];
		const record = (time: number): void => void times.push(time);
		scheduler.requestAnimationFrame(record);
		scheduler.runDueFrame();
		assert.deepStrictEqual(times, []);
		pass(130);
		scheduler.runDueFrame();
		assert.deepStrictEqual(times, [120]);
		assert.strictEqual(timers.length, 0);
		scheduler.requestAnimationFrame(record);
		scheduler.runDueFrame();
		assert.deepStrictEqual(times, [120]);
		pass(110);
		fire();
		assert.deepStrictEqual(times, [120, 240]);
	});
});

describe("the global requestAnimationFrame", () => {
	it("asks the screen that was started last and still runs", () => {
		const first = manualSource();
		const second = manualSource();
		const calls: string[] = [];
		startAnimationFrames(first.source);
		requestAnimationFrame((time) => calls.push(`first ${time}`));
		startAnimationFrames(second.source);
		requestAnimationFrame((time) => calls.push(`second ${time}`));
		assert.deepStrictEqual([first.requests.size, second.requests.size], [1, 1]);
		stopAnimationFrames(second.source);
		requestAnimationFrame((time) => calls.push(`third ${time}`));
		assert.deepStrictEqual([first.requests.size, second.requests.size], [2, 1]);
		first.frame(1);
		assert.deepStrictEqual(calls, ["first 1", "third 1"]);
		stopAnimationFrames(first.source);
	});

	it("gives out handles that cancel at the source they came from", () => {
		const first = manualSource();
		const second = manualSource();
		const calls: string[] = [];
		startAnimationFrames(first.source);
		const one = requestAnimationFrame(() => calls.push("one"));
		startAnimationFrames(second.source);
		const two = requestAnimationFrame(() => calls.push("two"));
		assert.notStrictEqual(one, two);
		cancelAnimationFrame(one);
		cancelAnimationFrame(one);
		cancelAnimationFrame(12345);
		assert.deepStrictEqual([first.requests.size, second.requests.size], [0, 1]);
		second.frame(1);
		cancelAnimationFrame(two);
		assert.deepStrictEqual(calls, ["two"]);
		stopAnimationFrames(first.source);
		stopAnimationFrames(second.source);
	});

	it("calls back on a timer while no screen runs", async () => {
		// The timer does not keep the process alive by itself.
		const alive = setInterval(() => {}, 1000);
		try {
			const cancelled = requestAnimationFrame(() => assert.fail("a cancelled callback was called"));
			const time = new Promise<number>((resolve) => requestAnimationFrame(resolve));
			cancelAnimationFrame(cancelled);
			assert.strictEqual((await time) % 120, 0);
		} finally {
			clearInterval(alive);
		}
	});

	it("reads where the elements of a component that no frame showed yet are going to be", async () => {
		const tui = new TestTui(20, 6);
		const panels = [new Panel(), new Panel()];
		for (const panel of panels) panel.box.append(new TextBlock("text"));
		tui.host.setLayoutRoot(new VStack([panels[0]!]));
		tui.host.start();
		try {
			const read = (panel: Panel): Promise<unknown> => {
				return new Promise((resolve) => requestAnimationFrame(() => resolve(panel.box.getBoundingClientRect())));
			};
			assert.deepStrictEqual(await read(panels[0]!), { x: 0, y: 0, width: 20, height: 1 });
			await tui.flush();
			tui.host.setLayoutRoot(new VStack(panels));
			assert.deepStrictEqual(await read(panels[1]!), { x: 0, y: 1, width: 20, height: 1 });
		} finally {
			tui.stop();
		}
	});

	it("runs before the frame of a screen is laid out, and reads where its elements are", async () => {
		const tui = new TestTui(20, 6);
		const panel = new Panel();
		const view = new ScrollView();
		view.style.height = 2;
		view.append(new TextBlock("a\nb\nc"));
		const label = new TextBlock("before");
		panel.box.append(view, label);
		tui.host.setLayoutRoot(new VStack([panel]));
		await tui.start();
		try {
			const seen = await new Promise<unknown>((resolve) => {
				requestAnimationFrame(() => {
					label.textContent = "after";
					resolve([view.clientHeight, view.scrollHeight, label.getBoundingClientRect().y]);
				});
			});
			assert.deepStrictEqual(seen, [2, 3, 2]);
			await tui.flush();
			assert.strictEqual(tui.screen()[2], "after");
		} finally {
			tui.stop();
		}
	});
});
