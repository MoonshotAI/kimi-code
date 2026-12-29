import assert from "node:assert";
import { afterEach, beforeEach, describe, it } from "node:test";
import { renderElementToAnsiLines } from "../src/dom/document.ts";
import { Box, type FlexItemStyle, ScrollView, setHovered } from "../src/dom/element.ts";
import { Image } from "../src/dom/image.ts";
import { TextBlock } from "../src/dom/text.ts";
import {
	type CellDimensions,
	getCellDimensions,
	resetCapabilitiesCache,
	setCapabilities,
	setCellDimensions,
	setImageTranscoder,
} from "../src/terminal-image.ts";
import { visibleWidth } from "../src/utils.ts";
import { withoutScrollbars } from "./dom-scroll-bars.ts";

function png(widthPx: number, heightPx: number): string {
	const header = Buffer.alloc(24);
	Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(header);
	header.writeUInt32BE(widthPx, 16);
	header.writeUInt32BE(heightPx, 20);
	return header.toString("base64");
}

function image(src: `data:${string}`, style: FlexItemStyle = {}): Image {
	const element = new Image();
	element.src = src;
	element.alt = "[image]";
	Object.assign(element.style, style);
	return element;
}

function placement(lines: readonly string[]): string {
	for (const [row, line] of lines.entries()) {
		const match = /\x1b_G([^;]*);/.exec(line);
		if (!match) continue;
		const controls = new Map(match[1]!.split(",").map((control) => control.split("=") as [string, string]));
		const at = `${controls.get("c")}x${controls.get("r")} at ${row},${visibleWidth(line.slice(0, match.index))}`;
		const x = controls.get("x");
		return x === undefined ? at : `${at} from ${x},${controls.get("y")} ${controls.get("w")}x${controls.get("h")}`;
	}
	return "none";
}

describe("Image", () => {
	let cellDimensions: CellDimensions;

	beforeEach(() => {
		cellDimensions = getCellDimensions();
		setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
	});

	afterEach(() => {
		setCellDimensions(cellDimensions);
		setImageTranscoder(undefined);
		resetCapabilitiesCache();
	});

	it("takes the size Chrome 159 gives an 800x600 <img> with max-width: 100% in a 200px wide box", () => {
		setCellDimensions({ widthPx: 1, heightPx: 1 });
		const src = `data:image/png;base64,${png(800, 600)}` as const;
		const sizes = [
			[{}, "200x150"],
			[{ maxWidth: 40, maxHeight: 11 }, "15x11"],
			[{ width: 40 }, "40x30"],
			[{ height: 11 }, "15x11"],
			[{ width: 40, height: 11 }, "40x11"],
			[{ width: 40, maxHeight: 11 }, "40x11"],
			[{ height: 11, maxWidth: 5 }, "5x11"],
			[{ minHeight: 200 }, "200x200"],
			[{ maxHeight: 30, minWidth: 60 }, "60x30"],
		] as const;
		for (const [style, size] of sizes) {
			assert.strictEqual(placement(renderElementToAnsiLines(image(src, style), 200)), `${size} at 0,0`);
		}
		assert.strictEqual(
			placement(renderElementToAnsiLines(image(src, { minWidth: 300 }), 200)),
			"200x225 at 0,0 from 0,0 534x600",
		);
	});

	it("counts its natural size in cells of the terminal's cell size", () => {
		setCellDimensions({ widthPx: 10, heightPx: 20 });
		const element = image(`data:image/png;base64,${png(800, 600)}`);
		assert.deepStrictEqual([element.naturalWidth, element.naturalHeight], [80, 30]);
		assert.strictEqual(placement(renderElementToAnsiLines(element, 100)), "80x30 at 0,0");
	});

	it("shows the part of it a scroll view shows", () => {
		setCellDimensions({ widthPx: 10, heightPx: 20 });
		const view = new ScrollView();
		view.style.height = 10;
		withoutScrollbars(view);
		view.append(image(`data:image/png;base64,${png(800, 600)}`));
		view.scrollTop = 5;
		assert.strictEqual(placement(renderElementToAnsiLines(view, 100)), "80x10 at 0,0 from 0,100 800x200");
	});

	it("stands at its cell, with the text before and after it on its row", () => {
		setCellDimensions({ widthPx: 10, heightPx: 20 });
		const row = new Box();
		row.style.flexDirection = "row";
		const after = new TextBlock("after");
		row.append(new TextBlock("before"), image(`data:image/png;base64,${png(40, 40)}`), after);
		const lines = renderElementToAnsiLines(row, 40);
		assert.strictEqual(placement(lines), "4x2 at 0,6");
		assert.match(lines[0]!, /^before\x1b_G[^\x1b]*\x1b\\.*after/);
	});

	it("shows its alt text, and has no natural size, where the terminal cannot show it", () => {
		setCellDimensions({ widthPx: 10, heightPx: 20 });
		const jpeg = image(`data:image/jpeg;base64,${Buffer.from("jpeg").toString("base64")}`);
		assert.deepStrictEqual(renderElementToAnsiLines(jpeg, 40), ["[image]"]);
		assert.deepStrictEqual([jpeg.naturalWidth, jpeg.naturalHeight], [0, 0]);

		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const pngImage = image(`data:image/png;base64,${png(80, 60)}`);
		assert.deepStrictEqual(renderElementToAnsiLines(pngImage, 40), ["[image]"]);
		assert.strictEqual(pngImage.naturalWidth, 0);
		pngImage.alt = "";
		assert.deepStrictEqual(renderElementToAnsiLines(pngImage, 40), []);
	});

	it("takes the size its styles give it in the state it is in", () => {
		const element = image(`data:image/png;base64,${png(80, 80)}`, { width: 4 });
		element.style["&:hover"] = { width: 10 };
		const before = placement(renderElementToAnsiLines(element, 40));
		setHovered(element, true);
		assert.deepStrictEqual([before, placement(renderElementToAnsiLines(element, 40))], ["4x2 at 0,0", "10x5 at 0,0"]);
	});

	it("shows an image the registered transcoder turns into PNG", () => {
		setCellDimensions({ widthPx: 10, heightPx: 20 });
		const converted = png(80, 60);
		setImageTranscoder((_data, mimeType) => (mimeType === "image/jpeg" ? converted : null));
		const lines = renderElementToAnsiLines(image("data:image/jpeg;base64,/9j/"), 40);
		assert.strictEqual(placement(lines), "8x3 at 0,0");
		assert.ok(lines[0]!.includes(`;${converted}\x1b\\`));
	});

	it("shows nothing for an empty src, as for one that is not base64", () => {
		const empty = new Image();
		assert.deepStrictEqual([empty.src, empty.naturalWidth], ["", 0]);
		assert.deepStrictEqual(renderElementToAnsiLines(empty, 40), []);
		assert.deepStrictEqual(renderElementToAnsiLines(image(`data:image/png,${png(8, 8)}`), 40), ["[image]"]);
	});
});
