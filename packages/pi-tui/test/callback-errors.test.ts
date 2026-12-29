import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { Box } from "../src/dom/element.ts";
import { ResizeObserver } from "../src/dom/resize-observer.ts";
import { TextBlock } from "../src/dom/text.ts";
import { collectCallbackErrors } from "./callback-errors.ts";
import { TestTui } from "./test-tui.ts";

class Broken extends Box {
	override connectedCallback(): void {
		throw new Error("connected");
	}

	override disconnectedCallback(): void {
		throw new Error("disconnected");
	}
}

describe("Errors that callbacks throw", () => {
	it("go to the handler from every kind of callback, and the screen goes on without writing them", async (t) => {
		const errors = collectCallbackErrors(t);
		const tui = new TestTui(20, 3);
		const line = new TextBlock("before");
		const broken = new Broken();
		await tui.start();
		try {
			tui.document.root.append(line, broken);
			new ResizeObserver(() => {
				throw new Error("resize");
			}).observe(line);
			line.addEventListener("keydown", () => {
				throw new Error("listener");
			});
			line.addEventListener("keydown", () => (line.textContent = "after"));
			line.focusable = true;
			line.focus();
			assert.deepStrictEqual(await tui.draw(), ["before", "", ""]);
			tui.terminal.sendInput("x");
			broken.remove();
			await new Promise<void>((resolve) => {
				tui.host.requestAnimationFrame(() => {
					throw new Error("frame");
				});
				tui.host.requestAnimationFrame(() => resolve());
			});
			assert.deepStrictEqual(await tui.draw(), ["after", "", ""]);
			assert.deepStrictEqual(errors, ["connected", "resize", "listener", "disconnected", "frame"]);
		} finally {
			tui.stop();
		}
	});

	it("are uncaught exceptions while there is no handler", () => {
		const source = (path: string): string => JSON.stringify(new URL(`../src/${path}`, import.meta.url).href);
		const script = `
			import { AnimationFrameScheduler } from ${source("animation-frame.ts")};
			import { TuiDocument } from ${source("dom/document.ts")};
			import { Box } from ${source("dom/element.ts")};
			import { TuiEvent } from ${source("dom/events.ts")};
			import { layoutDocument } from ${source("dom/layout.ts")};
			import { ResizeObserver } from ${source("dom/resize-observer.ts")};
			const fail = (name) => { throw new Error(name); };
			const document = new TuiDocument({ requestRender() {} });
			class Broken extends Box {
				connectedCallback() { fail("connected"); }
				disconnectedCallback() { fail("disconnected"); }
			}
			const errors = [];
			process.on("uncaughtException", (error) => {
				errors.push(error.message);
				if (errors.length === 5) console.log(errors.join());
			});
			const box = new Broken();
			document.root.append(box);
			box.addEventListener("change", () => fail("listener"));
			box.dispatchEvent(new TuiEvent("change"));
			new ResizeObserver(() => fail("resize")).observe(box);
			layoutDocument(document, 10, 2);
			box.remove();
			new AnimationFrameScheduler().requestAnimationFrame(() => fail("frame"));
			setTimeout(() => {}, 500);
		`;
		const child = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
			encoding: "utf8",
			timeout: 10_000,
		});
		assert.strictEqual(child.stdout, "connected,listener,resize,disconnected,frame\n", child.stderr);
	});

	it("end the process while nothing catches them", () => {
		const dom = JSON.stringify(new URL("../src/dom/index.ts", import.meta.url).href);
		const script = `
			import { Box, TuiEvent } from ${dom};
			const box = new Box();
			box.addEventListener("change", () => { throw new Error("listener failed"); });
			box.dispatchEvent(new TuiEvent("change"));
			setTimeout(() => console.log("still running"), 100);
		`;
		const child = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
			encoding: "utf8",
			timeout: 10_000,
		});
		assert.strictEqual(child.status, 1);
		assert.strictEqual(child.stdout, "");
		assert.match(child.stderr, /Error: listener failed\n\s+at /);
	});
});
