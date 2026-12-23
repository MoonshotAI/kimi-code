import { getImageLineExtent, splitImageLine } from "../terminal-image.ts";
import type { Rect } from "./element.ts";

export interface ImagePlacement {
	readonly row: number;
	readonly column: number;
	readonly sequence: string;
	readonly covers: Rect;
}

export interface FrameLayer {
	readonly images: readonly ImagePlacement[];
	readonly boxes: readonly Rect[];
}

export function placeImageLine(
	line: string,
	row: number,
	column: number,
	width: number,
): { readonly text: string; readonly images: ImagePlacement[] } {
	const { text, commands } = splitImageLine(line);
	return { text, images: commands.map((command) => placeImage(command.sequence, row, column + command.column, width)) };
}

function placeImage(sequence: string, row: number, column: number, width: number): ImagePlacement {
	const extent = getImageLineExtent(sequence);
	const firstRow = extent?.firstRow ?? 0;
	const lastRow = extent?.lastRow ?? 0;
	const columns = extent ? extent.endCol - extent.startCol : Number.POSITIVE_INFINITY;
	return {
		row,
		column,
		sequence,
		covers: { x: column, y: row + firstRow, width: Math.min(columns, width - column), height: lastRow - firstRow + 1 },
	};
}

export function uncoveredImages(layers: readonly FrameLayer[]): ImagePlacement[] {
	const shown: ImagePlacement[] = [];
	layers.forEach((layer, index) => {
		const above = layers.slice(index + 1).flatMap(({ boxes }) => boxes);
		for (const image of layer.images) {
			if (!above.some((box) => overlaps(box, image.covers))) shown.push(image);
		}
	});
	return shown;
}

function overlaps(a: Rect, b: Rect): boolean {
	return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}
