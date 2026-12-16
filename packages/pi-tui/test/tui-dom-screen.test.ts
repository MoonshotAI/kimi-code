import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Text } from "../src/components/text.ts";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { CellCanvas, type PaintContext, ScrollView } from "../src/dom/element.ts";
import type { Terminal } from "../src/terminal.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import type { TuiBase } from "../src/tui.ts";
import { TuiAltScreen } from "../src/tui-alt-screen.ts";
import { TuiDomScreen } from "../src/tui-dom-screen.ts";
import { visibleWidth } from "../src/utils.ts";
import { TestTui } from "./test-tui.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

const BEGIN_FRAME = "\x1b[?2026h";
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
			assert.deepStrictEqual(dom, alt);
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
			assert.strictEqual(output, exitOutput(mode, "alt"), mode);
			assert.ok(output.includes("\x1b[?1049h"), mode);
		}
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
		assert.deepStrictEqual(observed, [3, 4, 4]);
		assert.deepStrictEqual(tui.screen(), ["top 4", "five", "six"]);
		assert.strictEqual(tui.writes.filter((data) => data.startsWith(BEGIN_FRAME)).length, 1);

		dispose();
		scroll.scrollTop = 3;
		await tui.flush();
		assert.deepStrictEqual(observed, [3, 4, 4]);
		assert.deepStrictEqual(tui.screen(), ["top 4", "four", "five"]);
		tui.stop();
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
