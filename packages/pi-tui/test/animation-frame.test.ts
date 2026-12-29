import assert from "node:assert";
import { describe, it } from "node:test";
import { type AnimationClock, AnimationFrameScheduler, animationFrames } from "../src/animation-frame.ts";
import { VStack } from "../src/components/v-stack.ts";
import { Box, DOM_ELEMENT, type DomComponent, ScrollView, TextBlock } from "../src/dom/index.ts";
import { TuiAltScreen } from "../src/tui-alt-screen.ts";
import { TuiMainScreen } from "../src/tui-main-screen.ts";
import { TestTui } from "./test-tui.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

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
		/** Has the frames of the screens that run come from this clock, until a screen starts while none runs. */
		install: () => void Object.assign(animationFrames, { clock }),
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

describe("requestAnimationFrame", () => {
	it("keeps the callbacks while no screen runs, without a timer, and calls them once a screen starts", async () => {
		const { install, timers } = manualClock();
		install();
		const times: number[] = [];
		const cancelled = requestAnimationFrame(() => assert.fail("a cancelled callback was called"));
		requestAnimationFrame((time) => times.push(time));
		cancelAnimationFrame(cancelled);
		const tui = new TestTui(20, 2);
		tui.host.requestAnimationFrame((time) => times.push(time));
		// Without a timer, nothing can call them later either.
		assert.deepStrictEqual([timers.length, times], [0, []]);
		tui.host.start();
		try {
			const time = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
			assert.deepStrictEqual(times, [time, time]);
		} finally {
			tui.stop();
		}
	});

	for (const Screen of [TuiMainScreen, TuiAltScreen]) {
		it(`shares the frames and the handles of the ${Screen.name} that runs`, () => {
			const { install, timers, pass, fire } = manualClock();
			const tui = new Screen(new VirtualTerminal(20, 2));
			tui.start();
			try {
				install();
				const calls: string[] = [];
				tui.requestAnimationFrame((time) => calls.push(`screen ${time}`));
				requestAnimationFrame((time) => calls.push(`global ${time}`));
				cancelAnimationFrame(tui.requestAnimationFrame(() => assert.fail("a cancelled callback was called")));
				tui.cancelAnimationFrame(requestAnimationFrame(() => assert.fail("a cancelled callback was called")));
				assert.strictEqual(timers.length, 1);
				pass(120);
				fire();
				assert.deepStrictEqual(calls, ["screen 120", "global 120"]);
			} finally {
				tui.stop();
			}
		});
	}

	it("goes on while one of several screens still runs", () => {
		const { install, pass, fire } = manualClock();
		const screens = [new TestTui(20, 2), new TestTui(20, 2)];
		for (const { host } of screens) host.start();
		try {
			install();
			const times: number[] = [];
			for (const screen of [screens[1]!, screens[0]!]) {
				requestAnimationFrame((time) => times.push(time));
				pass(120);
				fire();
				screen.stop();
			}
			assert.deepStrictEqual(times, [120, 240]);
		} finally {
			for (const screen of screens) screen.stop();
		}
	});
});

/** A screen that shows a line, with its animation frames on a manual clock. */
async function animatedScreen() {
	const manual = manualClock();
	const tui = new TestTui(20, 2);
	const label = new TextBlock("before");
	tui.document.root.append(label);
	await tui.start();
	manual.install();
	/** Whether a frame with the text was written. */
	const shows = (text: string): boolean => tui.writes.some((write) => write.includes(text));
	return { ...manual, tui, label, shows };
}

describe("Animation frames of TuiDomScreen", () => {
	it("are written in the task that runs their callbacks, however long ago the last frame was", async () => {
		const { tui, label, shows, pass, fire } = await animatedScreen();
		try {
			for (const text of ["idle", "busy"]) {
				// A frame that was just drawn holds the ones that requestRender() asks for back.
				if (text === "busy") tui.host.renderNow();
				requestAnimationFrame(() => {
					label.textContent = text;
				});
				pass(120);
				assert.strictEqual(shows(text), false);
				fire();
				assert.strictEqual(shows(text), true, text);
			}
			const { length } = tui.writes;
			await tui.flush();
			assert.strictEqual(tui.writes.length, length);
		} finally {
			tui.stop();
		}
	});

	it("are laid out after the callbacks, and draw nothing when these change nothing", async () => {
		const { tui, label, pass, fire } = await animatedScreen();
		const order: string[] = [];
		tui.host.addLayoutEffect(() => void order.push("layout"));
		try {
			await tui.draw();
			order.length = 0;
			requestAnimationFrame(() => order.push("callback"));
			pass(120);
			fire();
			await tui.flush();
			assert.deepStrictEqual(order.splice(0), ["callback"]);
			requestAnimationFrame(() => {
				order.push("callback");
				label.textContent = "after";
			});
			tui.host.requestAnimationFrame(() => order.push("callback"));
			pass(120);
			fire();
			await tui.flush();
			assert.deepStrictEqual(order, ["callback", "callback", "layout"]);
		} finally {
			tui.stop();
		}
	});

	it("do not come early with a frame that is drawn for something else", async () => {
		const { tui, label, shows, pass } = await animatedScreen();
		try {
			const times: number[] = [];
			requestAnimationFrame((time) => {
				times.push(time);
				label.textContent = "animated";
			});
			pass(119);
			label.textContent = "typed";
			await tui.flush();
			tui.host.renderNow();
			assert.deepStrictEqual([shows("typed"), times], [true, []]);
			// Its time came, and its timer still waits behind the frame drawn now.
			pass(1);
			tui.host.renderNow();
			assert.deepStrictEqual([shows("animated"), times], [true, [120]]);
		} finally {
			tui.stop();
		}
	});

	it("wait while the terminal has not read the last frame, and then run their callbacks once", async () => {
		const { tui, label, shows, pass, fire } = await animatedScreen();
		const reply = (): void => tui.terminal.sendInput("\x1b[0n");
		try {
			reply();
			label.textContent = "in flight";
			await tui.flush();
			assert.strictEqual(shows("in flight"), true);
			const times: number[] = [];
			requestAnimationFrame((time) => {
				times.push(time);
				label.textContent = "released";
			});
			for (let frame = 0; frame < 3; frame++) {
				pass(120);
				fire();
				tui.host.renderNow();
			}
			assert.deepStrictEqual(times, []);

			reply();
			await new Promise<void>((resolve) => process.nextTick(resolve));
			assert.deepStrictEqual([times, shows("released")], [[360], true]);
		} finally {
			tui.stop();
		}
	});
});

describe("The global requestAnimationFrame of a TuiDomScreen", () => {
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
