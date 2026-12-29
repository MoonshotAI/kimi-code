import {
	allocateImageId,
	encodeKitty,
	getCapabilities,
	getCellDimensions,
	getPngDimensions,
	registerKittyImageMetadata,
	transcodeToPng,
} from "../terminal-image.ts";
import { visibleWidth } from "../utils.ts";
import { type ParsedLine, parseAnsiLine } from "./ansi-line.ts";
import { cellColor, TRANSPARENT } from "./cell-buffer.ts";
import {
	type BaseBoxStyle,
	type CanvasHooks,
	type CharStyle,
	Element,
	ensureExtras,
	type FlexItemStyle,
	hooksSymbol,
	invalidateLayout,
	layoutSymbol,
	type PaintContext,
	type Rect,
	type StateStyles,
} from "./element.ts";
import { TEXT_ATTRIBUTES } from "./text.ts";

interface Picture {
	readonly png: string;
	readonly widthPx: number;
	readonly heightPx: number;
}

interface Size {
	readonly width: number;
	readonly height: number;
}

type ImageStyle = FlexItemStyle & CharStyle & Pick<BaseBoxStyle, "cursor">;

/**
 * An image from a `data:` URL, as an `<img>` shows one. It takes the size Chrome gives an `<img>` with the same width,
 * height and limits in its style, except that it is never wider than the layout lets it be, as with `max-width: 100%`,
 * unless `minWidth` asks for more. Terminals without the Kitty graphics protocol show its `alt` text on one row instead.
 */
export class Image extends Element {
	declare readonly style: ImageStyle & StateStyles<ImageStyle>;
	/** @internal */
	override readonly [hooksSymbol]: CanvasHooks = {
		measureWidth: (width) => this.measureWidth(width),
		measureHeight: (width) => this.measureHeight(width),
		paint: (context) => this.paint(context),
	};
	private source: `data:${string}` | "" = "";
	private altText = "";
	private picture: Picture | null | undefined;
	private imageId = 0;
	private registered: { readonly picture: Picture; readonly size: Size } | undefined;
	private placement: { readonly key: string; readonly sequence: string } | undefined;

	constructor() {
		super();
		ensureExtras(this[layoutSymbol]).layoutChanges = "polled";
	}

	/** A base64 `data:` URL of a PNG, or of an image a registered transcoder turns into one; "" for none. */
	get src(): `data:${string}` | "" {
		return this.source;
	}

	set src(src: `data:${string}` | "") {
		if (src === this.source) return;
		this.source = src;
		this.picture = undefined;
		invalidateLayout(this)?.requestRender();
	}

	get alt(): string {
		return this.altText;
	}

	set alt(alt: string) {
		if (alt === this.altText) return;
		this.altText = alt;
		invalidateLayout(this)?.requestRender();
	}

	/** The width of the image at its own size, in cells; 0 when the terminal cannot show it. */
	get naturalWidth(): number {
		const picture = this.shownPicture();
		return picture ? cells(naturalSize(picture).width) : 0;
	}

	/** The height of the image at its own size, in cells; 0 when the terminal cannot show it. */
	get naturalHeight(): number {
		const picture = this.shownPicture();
		return picture ? cells(naturalSize(picture).height) : 0;
	}

	private measureWidth(width: number): number {
		const picture = this.shownPicture();
		return picture ? this.usedSize(picture, width).width : visibleWidth(this.altText);
	}

	private measureHeight(width: number): number {
		const picture = this.shownPicture();
		if (picture) return this.usedSize(picture, width).height;
		return this.altText ? 1 : 0;
	}

	private paint(context: PaintContext): void {
		const picture = this.shownPicture();
		if (!picture) {
			if (this.altText) context.writeLine(this.altLine(), 0, 0);
			return;
		}
		const size = this.usedSize(picture, context.width);
		context.placeImage({ x: 0, y: 0, ...size }, (shown) => this.sequence(picture, size, shown));
	}

	private shownPicture(): Picture | null {
		if (getCapabilities().images !== "kitty") return null;
		if (this.picture === undefined) this.picture = decode(this.source);
		return this.picture;
	}

	private usedSize(picture: Picture, available: number): Size {
		const natural = naturalSize(picture);
		const { style } = this[layoutSymbol];
		const own = replacedSize(natural, style, Number.POSITIVE_INFINITY);
		const size = cells(own.width) <= available ? own : replacedSize(natural, style, available);
		return { width: cells(size.width), height: cells(size.height) };
	}

	private sequence(picture: Picture, size: Size, shown: Rect): string {
		const { registered } = this;
		if (
			registered?.picture !== picture ||
			registered.size.width !== size.width ||
			registered.size.height !== size.height
		) {
			this.imageId ||= allocateImageId();
			registerKittyImageMetadata({
				imageId: this.imageId,
				columns: size.width,
				rows: size.height,
				widthPx: picture.widthPx,
				heightPx: picture.heightPx,
			});
			this.registered = { picture, size };
			this.placement = undefined;
		}
		const key = `${shown.x},${shown.y},${shown.width},${shown.height}`;
		if (this.placement?.key === key) return this.placement.sequence;
		const whole = shown.width === size.width && shown.height === size.height;
		const sequence = encodeKitty(picture.png, {
			columns: shown.width,
			rows: shown.height,
			imageId: this.imageId,
			moveCursor: false,
			source: whole ? undefined : sourceRect(picture, size, shown),
		});
		this.placement = { key, sequence };
		return sequence;
	}

	private altLine(): ParsedLine {
		const { style } = this;
		const line = parseAnsiLine(this.altText);
		let attrs = 0;
		for (const [key, attr] of TEXT_ATTRIBUTES) {
			if (style[key]) attrs |= attr;
		}
		line.fg.fill(cellColor(style.color));
		line.bg.fill(style.backgroundColor === undefined ? TRANSPARENT : cellColor(style.backgroundColor));
		line.attrs.fill(attrs);
		return line;
	}
}

function decode(src: string): Picture | null {
	const comma = src.indexOf(",");
	if (comma === -1) return null;
	const [mimeType = "", ...parameters] = src.slice("data:".length, comma).split(";");
	if (parameters.at(-1)?.toLowerCase() !== "base64") return null;
	const data = src.slice(comma + 1);
	const png = mimeType.toLowerCase() === "image/png" ? data : transcodeToPng(data, mimeType);
	const dimensions = png ? getPngDimensions(png) : null;
	if (!png || !dimensions || dimensions.widthPx <= 0 || dimensions.heightPx <= 0) return null;
	return { png, widthPx: dimensions.widthPx, heightPx: dimensions.heightPx };
}

function naturalSize(picture: Picture): Size {
	const cell = getCellDimensions();
	return { width: picture.widthPx / cell.widthPx, height: picture.heightPx / cell.heightPx };
}

function cells(size: number): number {
	return Math.max(1, Math.round(size));
}

// https://www.w3.org/TR/CSS21/visudet.html#min-max-widths
function replacedSize(natural: Size, style: FlexItemStyle, widthCap: number): Size {
	const minWidth = style.minWidth ?? 0;
	const minHeight = style.minHeight ?? 0;
	const maxWidth = Math.max(minWidth, Math.min(style.maxWidth ?? Number.POSITIVE_INFINITY, widthCap));
	const maxHeight = Math.max(minHeight, style.maxHeight ?? Number.POSITIVE_INFINITY);
	const clampWidth = (width: number): number => Math.min(maxWidth, Math.max(minWidth, width));
	const clampHeight = (height: number): number => Math.min(maxHeight, Math.max(minHeight, height));
	const ratio = natural.width / natural.height;
	if (style.width !== undefined) {
		const width = clampWidth(style.width);
		return { width, height: clampHeight(style.height ?? width / ratio) };
	}
	if (style.height !== undefined) {
		const height = clampHeight(style.height);
		return { width: clampWidth(height * ratio), height };
	}
	const { width, height } = natural;
	if (width > maxWidth && height > maxHeight) {
		return maxWidth / width <= maxHeight / height
			? { width: maxWidth, height: Math.max(minHeight, maxWidth / ratio) }
			: { width: Math.max(minWidth, maxHeight * ratio), height: maxHeight };
	}
	if (width < minWidth && height < minHeight) {
		return minWidth / width <= minHeight / height
			? { width: Math.min(maxWidth, minHeight * ratio), height: minHeight }
			: { width: minWidth, height: Math.min(maxHeight, minWidth / ratio) };
	}
	if (width < minWidth && height > maxHeight) return { width: minWidth, height: maxHeight };
	if (width > maxWidth && height < minHeight) return { width: maxWidth, height: minHeight };
	if (width > maxWidth) return { width: maxWidth, height: Math.max(minHeight, maxWidth / ratio) };
	if (width < minWidth) return { width: minWidth, height: Math.min(maxHeight, minWidth / ratio) };
	if (height > maxHeight) return { width: Math.max(minWidth, maxHeight * ratio), height: maxHeight };
	if (height < minHeight) return { width: Math.min(maxWidth, minHeight * ratio), height: minHeight };
	return natural;
}

function sourceRect(picture: Picture, size: Size, shown: Rect): Rect {
	const x = Math.floor((picture.widthPx * shown.x) / size.width);
	const y = Math.floor((picture.heightPx * shown.y) / size.height);
	const right = Math.ceil((picture.widthPx * (shown.x + shown.width)) / size.width);
	const bottom = Math.ceil((picture.heightPx * (shown.y + shown.height)) / size.height);
	return {
		x,
		y,
		width: Math.max(1, Math.min(picture.widthPx, right) - x),
		height: Math.max(1, Math.min(picture.heightPx, bottom) - y),
	};
}
