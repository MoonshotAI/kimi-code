import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { ProcessTerminal } from "../src/terminal.ts";

describe("ProcessTerminal keyboard on Windows", { skip: !["arm64", "x64"].includes(process.arch) }, () => {
	const cache = createRequire(import.meta.url).cache;
	const helperPath = fileURLToPath(
		new URL(`../native/win32/prebuilds/win32-${process.arch}/win32-platform.node`, import.meta.url),
	);
	const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
	const termProgram = process.env['TERM_PROGRAM'];
	const write = process.stdout.write;
	let shiftPressed = false;
	let vtInputRequests = 0;
	let received: string[] = [];
	let terminal: ProcessTerminal;

	beforeEach(() => {
		const module = new Module(helperPath);
		module.exports = {
			getText: async () => null,
			getImage: async () => null,
			isModifierPressed: (key: string) => key === "shift" && shiftPressed,
			enableVirtualTerminalInput: () => {
				vtInputRequests += 1;
				return true;
			},
		};
		cache[helperPath] = module;
		delete process.env['TERM_PROGRAM'];
		Object.defineProperty(process, "platform", { ...platform, value: "win32" });
		process.stdout.write = (() => true) as typeof process.stdout.write;
		received = [];
		vtInputRequests = 0;
		terminal = new ProcessTerminal();
		terminal.start(
			(data) => received.push(data),
			() => {},
		);
	});

	afterEach(() => {
		terminal.stop();
		process.stdout.write = write;
		Object.defineProperty(process, "platform", platform);
		if (termProgram !== undefined) process.env['TERM_PROGRAM'] = termProgram;
		delete cache[helperPath];
	});

	it("asks the console to report modified keys such as Shift+Tab", () => {
		assert.equal(vtInputRequests, 1);
	});

	it("tells Shift+Enter from Enter, which the console sends as the same byte", () => {
		shiftPressed = true;
		process.stdin.emit("data", "\r");
		shiftPressed = false;
		process.stdin.emit("data", "\r");
		assert.deepEqual(received, ["\x1b[13;2u", "\r"]);
	});
});
