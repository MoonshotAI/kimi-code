import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { after, before, describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Input } from "../src/components/input.ts";
import { ScrollView as LegacyScrollView } from "../src/components/scroll-view.ts";
import { Text } from "../src/components/text.ts";
import { VStack } from "../src/components/v-stack.ts";
import { DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { rgbColor, rgbToAnsi256 } from "../src/colors.ts";
import { withAlpha } from "../src/dom/color.ts";
import { Box, CellCanvas, type PaintContext, ScrollView } from "../src/dom/element.ts";
import { TextBlock } from "../src/dom/text.ts";
import type { Terminal } from "../src/terminal.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import type { TuiBase } from "../src/tui.ts";
import { TuiAltScreen } from "../src/tui-alt-screen.ts";
import { TuiDomScreen } from "../src/tui-dom-screen.ts";
import { visibleWidth } from "../src/utils.ts";
import { withoutScrollbars } from "./dom-scroll-bars.ts";
import { TestTui } from "./test-tui.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

const BEGIN_FRAME = "\x1b[?2026h";
/** Asks the terminal for its status, which it reports once it has read all that was written before. */
const STATUS_QUERY = "\x1b[5n";
const STATUS_OK = "\x1b[0n";
/** The query for the default colors and the 16 palette colors, ended by a device attributes request. */
const COLOR_QUERY = /\x1b\]10;\?\x07\x1b\]11;\?\x07(?:\x1b\]4;\d+;\?\x07){16}\x1b\[c/g;
const END_FRAME = "\x1b[?2026l";
const CLEAR_SCREEN = "\x1b[2J";

class LinesCanvas extends CellCanvas {
	lines: (width: number, height: number) => string[];

	constructor(lines: (width: number, height: number) => string[]) {
		super();
		this.lines = lines;
	}

	protected override measureWidth(width: number): number {
		return Math.max(0, ...this.lines(width, 0).map((line) => visibleWidth(line)));
	}

	protected override measureHeight(width: number): number {
		return this.lines(width, 0).length;
	}

	protected override paint(context: PaintContext): void {
		this.lines(context.width, context.height).forEach((line, y) => {
			context.writeLine(parseAnsiLine(line), 0, y);
		});
	}
}

class LifecycleTerminal extends VirtualTerminal {
	readonly events: string[] = [];

	override start(onInput: (data: string) => void, onResize: () => void): void {
		this.events.push("<start>");
		super.start(onInput, onResize);
	}

	override write(data: string): void {
		this.events.push(data);
		super.write(data);
	}

	override stop(): void {
		this.events.push("<stop>");
		super.stop();
	}
}

const isMouseTrackingWrite = (data: string): boolean => data.startsWith("\x1b[?1000h");
const frameWrites = (writes: readonly string[]): readonly string[] => writes.filter((data) => !isMouseTrackingWrite(data));

function lifecycleOutput(create: (terminal: Terminal) => TuiBase): string[][] {
	const terminal = new LifecycleTerminal(20, 3);
	const tui = create(terminal);
	tui.addChild(new Text("first\nsecond\n\x1b[1mthird\x1b[22m\nfourth", 0, 0));
	const steps: Array<() => void> = [
		() => tui.start(),
		() => tui.stop(),
		() => tui.start(),
		() => tui.stop({ preserveScreen: true }),
	];
	return steps.map((step) => {
		const from = terminal.events.length;
		step();
		return terminal.events.slice(from);
	});
}

function withEnvironment<T>(environment: Record<string, string | undefined>, run: () => T): T {
	const previous = Object.entries(environment).map(([key]) => [key, process.env[key]] as const);
	try {
		for (const [key, value] of Object.entries(environment)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		return run();
	} finally {
		for (const [key, value] of previous) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

const exitFixture = fileURLToPath(new URL("./fixtures/exit-without-stop.ts", import.meta.url));

function exitOutput(mode: "exit" | "stop", host: "alt" | "dom"): string {
	const result = spawnSync(process.execPath, [exitFixture, mode, host], {
		encoding: "utf8",
		env: {
			...process.env,
			TMUX: undefined,
			STY: undefined,
			ZELLIJ: undefined,
			TERM: "xterm-256color",
			PI_IMAGE_PROTOCOL: "none",
			PI_PROGRAM_STATUS: "1",
		},
		stdio: ["pipe", "pipe", "pipe"],
		timeout: 10_000,
	});
	assert.equal(result.status, 0, result.stderr);
	return result.stdout;
}

describe("TuiDomScreen lifecycle", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	for (const [name, environment] of [
		["outside a multiplexer", { TMUX: undefined, ZELLIJ: undefined, STY: undefined, TERM: "xterm-256color" }],
		["inside tmux", { TMUX: "/tmp/tmux/default,1,0", ZELLIJ: undefined, STY: undefined, TERM: "xterm-256color" }],
	] as const) {
		it(`writes the same start, stop and restart sequences as TuiAltScreen ${name}`, () => {
			const [alt, dom] = withEnvironment(environment, () => [
				lifecycleOutput((terminal) => new TuiAltScreen(terminal)),
				lifecycleOutput((terminal) => new TuiDomScreen(terminal)),
			]);
			assert.deepStrictEqual(
				dom.map((step) => step.filter((write) => !write.match(COLOR_QUERY) && write !== STATUS_QUERY)),
				alt,
			);
			assert.deepStrictEqual(
				dom.map((step) => step.filter((write) => write.match(COLOR_QUERY)).length),
				[1, 0, 1, 0],
			);
			assert.deepStrictEqual(
				dom.map((step) => step.filter((write) => write === STATUS_QUERY).length),
				[1, 0, 1, 0],
			);
			const [start, stop] = dom;
			assert.ok(start?.[0]?.startsWith("\x1b[?1049h\x1b[?7l"));
			assert.ok(!start?.[0]?.includes("\x1b[?1000h"));
			const startEventIndex = start?.indexOf("<start>") ?? -1;
			const mouseSequence = environment.TMUX === undefined ? "\x1b[?1003h" : "\x1b[?1002h";
			const mouseEventIndex = start?.findIndex((event) => event.includes(mouseSequence)) ?? -1;
			assert.ok(startEventIndex >= 0);
			assert.ok(mouseEventIndex > startEventIndex);
			if (environment.TMUX !== undefined) assert.ok(!start?.join("").includes("\x1b[?1003h"));
			assert.ok(stop?.at(-1)?.includes("\r\x1b[2K\x1b[1mthird\x1b[22m"));
		});
	}

	it("restores the terminal like TuiAltScreen when the process exits without stop()", () => {
		for (const mode of ["exit", "stop"] as const) {
			const output = exitOutput(mode, "dom");
			assert.strictEqual(output.match(COLOR_QUERY)?.length, 1, mode);
			assert.strictEqual(output.split(STATUS_QUERY).length, 2, mode);
			assert.strictEqual(output.replace(COLOR_QUERY, "").replace(STATUS_QUERY, ""), exitOutput(mode, "alt"), mode);
			assert.ok(output.includes("\x1b[?1049h"), mode);
		}
	});
});

describe("TuiDomScreen colors", () => {
	const background = (tui: TestTui) => {
		const { bgMode, bg } = tui.cell(0, 0);
		return bgMode === 0 ? "default" : `#${bg.toString(16).padStart(6, "0")}`;
	};
	const colorQueries = (tui: TestTui) => tui.writes.join("").match(COLOR_QUERY)?.length ?? 0;

	it("mixes colors with an opacity with the background the terminal reports, asked again when it turns light or dark", async () => {
		const tui = new TestTui(4, 1, { colorMode: "truecolor" });
		const block = new TextBlock("ab");
		block.style.backgroundColor = withAlpha(rgbColor(200, 0, 0), 0.25);
		tui.document.root.append(block);
		await tui.start();
		assert.strictEqual(colorQueries(tui), 1);
		assert.strictEqual(background(tui), "default");

		tui.terminal.sendInput("\x1b]11;rgb:0000/0000/2828\x07");
		tui.terminal.sendInput("\x1b[?1;2c");
		await tui.flush();
		assert.strictEqual(background(tui), "#32001e");

		tui.terminal.sendInput("\x1b[?997;2n");
		assert.strictEqual(colorQueries(tui), 2);
		tui.terminal.sendInput("\x1b]11;rgb:ffff/ffff/ffff\x07");
		tui.terminal.sendInput("\x1b[?1;2c");
		await tui.flush();
		assert.strictEqual(background(tui), "#f1bfbf");
		tui.stop();
	});

	it("writes colors down to the color mode it is given", async () => {
		const tui = new TestTui(4, 1, { colorMode: "256color" });
		const block = new TextBlock("ab");
		block.style.color = rgbColor(104, 168, 255);
		tui.document.root.append(block);
		await tui.start();
		assert.ok(tui.writes.at(-1)?.includes(`\x1b[38;5;${rgbToAnsi256(104, 168, 255)}mab`));
		tui.stop();
	});
});

describe("TuiDomScreen frames", () => {
	it("writes each frame once inside synchronized output and redraws fully only when needed", async () => {
		const tui = new TestTui(12, 3);
		let label = "hello";
		tui.document.root.append(new LinesCanvas(() => [label]));
		await tui.start();
		const firstFrame = frameWrites(tui.writes).at(-1) ?? "";
		assert.ok(firstFrame.startsWith(BEGIN_FRAME) && firstFrame.endsWith(END_FRAME));
		assert.ok(firstFrame.includes(CLEAR_SCREEN));
		assert.strictEqual(tui.host.fullRedraws, 1);
		assert.deepStrictEqual(tui.screen(), ["hello", "", ""]);

		const writes = frameWrites(tui.writes).length;
		label = "world";
		tui.host.requestRender();
		await tui.flush();
		assert.strictEqual(frameWrites(tui.writes).length, writes + 1);
		const frame = frameWrites(tui.writes).at(-1) ?? "";
		assert.ok(frame.startsWith(BEGIN_FRAME) && frame.endsWith(END_FRAME));
		assert.ok(!frame.includes(CLEAR_SCREEN));
		assert.strictEqual(tui.host.fullRedraws, 1);
		assert.deepStrictEqual(tui.screen(), ["world", "", ""]);

		tui.host.requestRender(true);
		await tui.flush();
		assert.ok(frameWrites(tui.writes).at(-1)?.includes(CLEAR_SCREEN));
		assert.strictEqual(tui.host.fullRedraws, 2);
		tui.stop();
	});

	it("lays the document out again and redraws the whole screen after a resize", async () => {
		const tui = new TestTui(12, 3);
		const canvas = new LinesCanvas((width, height) => [`${width}x${height}`]);
		Object.assign(canvas.style, { flexBasis: 0, flexGrow: 1 });
		tui.document.root.append(canvas);
		await tui.start();
		assert.deepStrictEqual(tui.screen(), ["12x3", "", ""]);

		await tui.resize(9, 4);
		assert.ok(frameWrites(tui.writes).at(-1)?.includes(CLEAR_SCREEN));
		assert.strictEqual(tui.host.fullRedraws, 2);
		assert.deepStrictEqual(tui.screen(), ["9x4", "", "", ""]);
		tui.stop();
	});

	it("does not write frames before start or after stop", async () => {
		const tui = new TestTui(12, 3);
		tui.document.root.append(new LinesCanvas(() => ["text"]));
		tui.host.requestRender();
		await tui.flush();
		assert.deepStrictEqual(tui.writes, []);
		await tui.start();
		tui.stop();
		const writes = tui.writes.length;
		tui.document.root.append(new LinesCanvas(() => ["more"]));
		await tui.flush();
		assert.strictEqual(tui.writes.length, writes);
	});
});

describe("TuiDomScreen layout effects", () => {
	it("runs effects after layout, lets them read the geometry, and coalesces their requests into one frame", async () => {
		const tui = new TestTui(20, 3);
		let heading = "";
		const header = new LinesCanvas(() => (heading ? [heading] : []));
		header.style.flexShrink = 0;
		const scroll = new ScrollView();
		Object.assign(scroll.style, { flexBasis: 0, flexGrow: 1 });
		withoutScrollbars(scroll);
		scroll.append(new LinesCanvas(() => ["one", "two", "three", "four", "five", "six"]));
		scroll.scrollTop = 99;
		tui.document.root.append(header, scroll);
		const observed: number[] = [];
		let scrollToEnd = true;
		const dispose = tui.host.addLayoutEffect(() => {
			observed.push(scroll.scrollTop);
			if (scrollToEnd) {
				scrollToEnd = false;
				scroll.scrollTop = 99;
			}
			const next = `top ${scroll.scrollTop}`;
			if (next === heading) return;
			heading = next;
			tui.host.requestRender();
			tui.host.requestRender();
		});
		await tui.start();
		// The view is three rows tall when the first effect scrolls it, and two once the heading shows.
		assert.deepStrictEqual(observed, [3, 3]);
		assert.deepStrictEqual(tui.screen(), ["top 3", "four", "five"]);
		assert.strictEqual(tui.writes.filter((data) => data.startsWith(BEGIN_FRAME)).length, 1);

		dispose();
		scroll.scrollTop = 4;
		await tui.flush();
		assert.deepStrictEqual(observed, [3, 3]);
		assert.deepStrictEqual(tui.screen(), ["top 3", "five", "six"]);
		tui.stop();
	});

	it("lays the page out for something that reads the geometry before the first frame, and between frames", async () => {
		const tui = new TestTui(20, 6);
		const box = new Box();
		const first = new TextBlock("one");
		const second = new TextBlock("two");
		box.append(first, second);
		let renders = 0;
		const before = new Text("head", 0, 0);
		const render = before.render.bind(before);
		before.render = (width) => {
			renders++;
			return render(width);
		};
		const mounted: DomComponent = { [DOM_ELEMENT]: () => box, render: () => [], invalidate: () => {} };
		tui.host.setLayoutRoot(new VStack([before, mounted]));
		assert.deepStrictEqual(second.getBoundingClientRect(), { x: 0, y: 0, width: 0, height: 0 });
		tui.host.start();
		try {
			assert.deepStrictEqual(second.getBoundingClientRect(), { x: 0, y: 2, width: 20, height: 1 });
			await tui.flush();
			assert.deepStrictEqual(tui.screen().slice(0, 3), ["head", "one", "two"]);

			renders = 0;
			before.setText("head\nmore");
			tui.host.requestRender();
			assert.strictEqual(second.getBoundingClientRect().y, 3);
			assert.strictEqual(first.getBoundingClientRect().y, 2);
			// The frame shows what was rendered for the reads.
			await tui.flush();
			assert.deepStrictEqual(tui.screen().slice(0, 4), ["head", "more", "one", "two"]);
			assert.strictEqual(renders, 1);

			first.textContent = "one\nand";
			assert.strictEqual(second.getBoundingClientRect().y, 4);
			await tui.flush();
			assert.deepStrictEqual(tui.screen().slice(0, 5), ["head", "more", "one", "and", "two"]);
			assert.strictEqual(renders, 2);
		} finally {
			tui.stop();
		}
	});

	it("does not re-enter [DOM_ELEMENT]() when setFocus inspects a component that reads geometry during construction", async () => {
		const tui = new TestTui(20, 4);
		let creations = 0;
		let rootBox: Box | undefined;
		let textNode: TextBlock | undefined;
		const component: DomComponent & { focused: boolean } = {
			focused: false,
			[DOM_ELEMENT]() {
				if (rootBox) return rootBox;
				creations++;
				const box = new Box();
				const label = new TextBlock("initial");
				box.append(label);
				void box.getBoundingClientRect().width;
				textNode = label;
				rootBox = box;
				return box;
			},
			render: () => [],
			invalidate: () => {},
		};
		const stack = new VStack([new Text("top", 0, 0)]);
		tui.host.setLayoutRoot(stack);
		await tui.start();
		try {
			stack.addChild(component);
			tui.host.setFocus(component);
			tui.host.requestRender();
			await tui.flush();
			assert.strictEqual(creations, 1);
			assert.strictEqual(textNode?.isConnected, true);
			textNode!.textContent = "updated";
			await tui.flush();
			assert.deepStrictEqual(tui.screen().slice(0, 2), ["top", "updated"]);
		} finally {
			tui.stop();
		}
	});

	it("honors a forced render requested from an effect without scheduling another frame", async () => {
		const tui = new TestTui(20, 3);
		tui.document.root.append(new LinesCanvas(() => ["text"]));
		await tui.start();
		const redraws = tui.host.fullRedraws;
		const writes = frameWrites(tui.writes).length;
		let force = true;
		tui.host.addLayoutEffect(() => {
			if (!force) return;
			force = false;
			tui.host.requestRender(true);
		});
		tui.host.requestRender();
		await tui.flush();
		assert.strictEqual(tui.host.fullRedraws, redraws + 1);
		assert.strictEqual(frameWrites(tui.writes).length, writes + 1);
		assert.ok(frameWrites(tui.writes).at(-1)?.includes(CLEAR_SCREEN));
		tui.stop();
	});

	it("bounds effects that keep requesting another pass", async () => {
		const tui = new TestTui(20, 3);
		await tui.start();
		const dispose = tui.host.addLayoutEffect(() => tui.host.requestRender());
		assert.throws(() => tui.host.renderNow(), /^Error: Layout effects did not stabilize after 10 passes$/);
		dispose();
		tui.host.renderNow();
		tui.stop();
	});
});

/**
 * Has timers and performance.now() go on only as `advance` says, a millisecond at a time. The timers of node:test do
 * not serve here: clearing one that ran already can drop another one that did not.
 */
function simulateTime(t: TestContext): { advance(ms: number): Promise<void> } {
	let now = performance.now();
	const timers = new Map<unknown, { readonly at: number; readonly run: () => void }>();
	t.mock.method(performance, "now", () => now);
	t.mock.method(globalThis, "setTimeout", (run: () => void, delay = 0) => {
		const timer = { unref: () => timer };
		timers.set(timer, { at: now + Math.max(1, delay), run });
		return timer;
	});
	t.mock.method(globalThis, "clearTimeout", (timer: unknown) => timers.delete(timer));
	return {
		async advance(ms) {
			for (let step = 0; step < ms; step++) {
				now++;
				const due = [...timers].filter(([, { at }]) => at <= now).toSorted(([, a], [, b]) => a.at - b.at);
				for (const [timer, { run }] of due) {
					if (timers.delete(timer)) run();
				}
				await new Promise<void>((resolve) => process.nextTick(resolve));
			}
		},
	};
}

/** A terminal at the end of a link that carries `bytesPerMs`, and takes `delay` milliseconds each way. */
class SlowTerminal extends VirtualTerminal {
	private readonly bytesPerMs: number;
	private readonly delay: number;
	private linkFreeAt = 0;

	constructor(columns: number, rows: number, bytesPerMs: number, delay: number) {
		super(columns, rows, { matchVisibleWidth: true });
		this.bytesPerMs = bytesPerMs;
		this.delay = delay;
		this.onReply((data) => {
			if (data === STATUS_OK) this.type(data);
		});
	}

	override write(data: string): void {
		this.linkFreeAt = Math.max(performance.now(), this.linkFreeAt) + Buffer.byteLength(data) / this.bytesPerMs;
		setTimeout(() => super.write(data), this.linkFreeAt + this.delay - performance.now());
	}

	type(data: string): void {
		setTimeout(() => this.sendInput(data), this.delay);
	}
}

describe("TuiDomScreen frames in flight", () => {
	const lines = (text: string) => new LinesCanvas(() => [text]);
	const frames = (tui: TestTui) => tui.writes.filter((data) => data.startsWith(BEGIN_FRAME));

	async function shown(text: string): Promise<{ tui: TestTui; canvas: LinesCanvas; show(text: string): Promise<void> }> {
		const tui = new TestTui(20, 3);
		const canvas = lines(text);
		tui.document.root.append(canvas);
		await tui.start();
		return {
			tui,
			canvas,
			async show(next) {
				canvas.lines = () => [next];
				tui.host.requestRender();
				await tui.flush();
			},
		};
	}

	it("asks once at the start, and neither asks nor waits again while the terminal does not answer", async () => {
		const { tui, show } = await shown("one");
		for (const text of ["two", "three"]) {
			await show(text);
			assert.strictEqual(tui.screen()[0], text);
		}
		assert.strictEqual(tui.writes.join("").split(STATUS_QUERY).length - 1, 1);
		tui.stop();
	});

	it("holds frames back until the terminal has read the last one, then draws the latest", async () => {
		const { tui, show } = await shown("one");
		tui.terminal.sendInput(STATUS_OK);
		await show("two");
		assert.ok(frames(tui).at(-1)!.endsWith(END_FRAME + STATUS_QUERY));
		const written = frames(tui).length;
		await show("three");
		await show("four");
		assert.strictEqual(frames(tui).length, written);

		tui.terminal.sendInput(STATUS_OK);
		await tui.flush();
		assert.strictEqual(frames(tui).length, written + 1);
		assert.strictEqual(tui.screen()[0], "four");
		tui.stop();
	});

	it("draws a frame it held back when no reply comes, and nothing after stop()", async (t) => {
		const { tui, canvas } = await shown("one");
		tui.terminal.sendInput(STATUS_OK);
		const clock = simulateTime(t);
		const draw = (text: string) => {
			canvas.lines = () => [text];
			tui.host.renderNow();
			return frames(tui).length;
		};
		const written = draw("two");
		assert.strictEqual(draw("three"), written);
		await clock.advance(249);
		assert.strictEqual(frames(tui).length, written);
		await clock.advance(1);
		assert.strictEqual(frames(tui).length, written + 1);
		assert.ok(frames(tui).at(-1)!.includes("hree"));

		assert.strictEqual(draw("four"), written + 1);
		tui.stop();
		const stopped = tui.writes.length;
		await clock.advance(500);
		assert.strictEqual(tui.writes.length, stopped);
	});

	it("does not take the late reply to a frame it gave up on for the reply to the next one", async (t) => {
		const { tui, canvas } = await shown("one");
		tui.terminal.sendInput(STATUS_OK);
		const clock = simulateTime(t);
		const draw = (text: string) => {
			canvas.lines = () => [text];
			tui.host.renderNow();
		};
		draw("two");
		draw("three");
		await clock.advance(250);
		draw("four");
		const written = frames(tui).length;
		tui.terminal.sendInput(STATUS_OK);
		await clock.advance(1);
		assert.strictEqual(frames(tui).length, written);
		tui.terminal.sendInput(STATUS_OK);
		await clock.advance(1);
		assert.strictEqual(frames(tui).length, written + 1);
		tui.stop();
	});

	it("keeps a late reply after an unheld timeout from releasing subsequent frames early", async (t) => {
		const { tui, canvas } = await shown("one");
		tui.terminal.sendInput(STATUS_OK);
		const clock = simulateTime(t);
		const draw = (text: string) => {
			canvas.lines = () => [text];
			tui.host.renderNow();
		};
		draw("two");
		await clock.advance(250);
		draw("three");
		draw("four");
		const written = frames(tui).length;
		tui.terminal.sendInput(STATUS_OK);
		await clock.advance(1);
		assert.strictEqual(frames(tui).length, written);
		tui.terminal.sendInput(STATUS_OK);
		await clock.advance(1);
		assert.strictEqual(frames(tui).length, written + 1);
		assert.ok(frames(tui).at(-1)!.includes("four"));
		await clock.advance(1250);
		draw("five");
		draw("six");
		const afterPause = frames(tui).length;
		tui.terminal.sendInput(STATUS_OK);
		await clock.advance(1);
		assert.strictEqual(frames(tui).length, afterPause + 1);
		tui.stop();
	});

	it("keeps the replies from components and input listeners", async () => {
		const { tui, show } = await shown("one");
		const heard: string[] = [];
		tui.host.addInputListener((data) => {
			heard.push(data);
			return undefined;
		});
		tui.terminal.sendInput(STATUS_OK);
		await show("two");
		tui.terminal.sendInput(STATUS_OK);
		tui.terminal.sendInput("x");
		assert.deepStrictEqual(heard, ["x"]);
		tui.stop();
	});

	it("writes nothing for a frame that shows what the last one did", async () => {
		const { tui, show } = await shown("one");
		const written = tui.writes.length;
		await show("one");
		assert.strictEqual(tui.writes.length, written);
		await show("two");
		assert.strictEqual(tui.writes.length, written + 1);
		tui.stop();
	});

	it("draws every row again when the terminal was another size for a moment", async () => {
		const { tui } = await shown("one");
		for (const [columns, rows] of [[10, 3], [20, 2]] as const) {
			const redraws = tui.host.fullRedraws;
			tui.terminal.resize(columns, rows);
			tui.terminal.resize(20, 3);
			await tui.flush();
			assert.strictEqual(tui.host.fullRedraws, redraws + 1);
			assert.strictEqual(tui.screen()[0], "one");
			await tui.draw();
			assert.strictEqual(tui.host.fullRedraws, redraws + 1);
		}
		tui.stop();
	});

	it("shows a typed character soon after three seconds of scrolling over a slow link", async (t) => {
		const clock = simulateTime(t);
		const terminal = new SlowTerminal(100, 30, 125, 20);
		// Turns this large leave no rows to scroll, so each frame takes the link longer than the time until the next one.
		const tui = new TuiDomScreen(terminal, { wheelScrollLines: 20 });
		const colored = (line: number) =>
			Array.from({ length: 8 }, (_, word) => `\x1b[38;2;${(line * 7) % 256};${word * 20};90mw${line * word}\x1b[0m`);
		const text = Array.from({ length: 3000 }, (_, line) => colored(line).join(" ")).join("\n");
		const input = new Input();
		const transcript = new LegacyScrollView(new Text(text, 0, 0), { primary: true });
		tui.setLayoutRoot(new VStack([{ component: transcript, basis: 0, grow: 1 }, input]));
		tui.setFocus(input);
		tui.start();
		for (let turn = 0; turn < 375; turn++) {
			terminal.type(`\x1b[<${turn % 200 < 100 ? 65 : 64};5;5M`);
			await clock.advance(8);
		}
		terminal.type("x");
		let latency = 0;
		while (latency < 1000 && !terminal.getViewport().some((line) => line.startsWith("> x"))) {
			await clock.advance(1);
			latency++;
		}
		tui.stop();
		assert.ok(latency <= 300, `${latency} ms`);
	});
});
