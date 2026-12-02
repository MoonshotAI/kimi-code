import { execSync } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { sanitizeTerminalPayload } from "./terminal-sanitize.ts";
import { visibleWidth } from "./utils.ts";

export type ImageProtocol = "kitty" | "iterm2" | "sixel" | null;

export interface TerminalCapabilities {
	images: ImageProtocol;
	trueColor: boolean;
	hyperlinks: boolean;
}

export interface CellDimensions {
	widthPx: number;
	heightPx: number;
}

export interface ImageDimensions {
	widthPx: number;
	heightPx: number;
}

export interface ImageRenderOptions {
	maxWidthCells?: number;
	maxHeightCells?: number;
	preserveAspectRatio?: boolean;
	/** Kitty image ID. If provided, reuses/replaces existing image with this ID. */
	imageId?: number;
	/** Whether Kitty should apply its default cursor movement after placement. */
	moveCursor?: boolean;
}

let cachedCapabilities: TerminalCapabilities | null = null;
/** True when the cache was set explicitly (setCapabilities), not derived from the environment. */
let capabilitiesExplicitlySet = false;
let capabilityOverrides: Partial<TerminalCapabilities> = {};

/**
 * True while the image protocol is the environment's Windows Terminal guess
 * rather than something the terminal confirmed.
 *
 * `WT_SESSION` is set by every Windows Terminal version, and sixel only
 * arrived in Preview 1.22 — stable builds did not render it for a long time
 * after. The guess must be confirmable by the startup probe, so it cannot
 * suppress that probe the way a positive identification does.
 */
let imagesProtocolGuessed = false;

export function imagesProtocolIsGuessed(): boolean {
	return imagesProtocolGuessed;
}

// Default cell dimensions - updated by TUI when terminal responds to query
let cellDimensions: CellDimensions = { widthPx: 9, heightPx: 18 };

export function getCellDimensions(): CellDimensions {
	return cellDimensions;
}

export function setCellDimensions(dims: CellDimensions): void {
	cellDimensions = dims;
}

/**
 * Checks whether the attached tmux client forwards OSC 8 hyperlinks to the
 * outer terminal. tmux only re-emits them when its `client_termfeatures` lists
 * `hyperlinks`, and strips them otherwise. On any error fallbacks `false`.
 */
function probeTmuxHyperlinks(): boolean {
	try {
		const termfeatures = execSync("tmux display-message -p '#{client_termfeatures}'", {
			encoding: "utf8",
			timeout: 250,
			stdio: ["ignore", "pipe", "ignore"],
		});
		return termfeatures
			.split(",")
			.map((feature) => feature.trim())
			.includes("hyperlinks");
	} catch {
		return false;
	}
}

function detectCapabilitiesFromEnvironment(tmuxForwardsHyperlink: () => boolean): TerminalCapabilities {
	const termProgram = process.env["TERM_PROGRAM"]?.toLowerCase() || "";
	const terminalEmulator = process.env["TERMINAL_EMULATOR"]?.toLowerCase() || "";
	const term = process.env["TERM"]?.toLowerCase() || "";
	const colorTerm = process.env["COLORTERM"]?.toLowerCase() || "";
	const hasTrueColorHint = colorTerm === "truecolor" || colorTerm === "24bit";
	const isWindowsConsole = process.platform === "win32";

	// Emit OSC 8 hyperlinks only when tmux confirms it forwards.
	// Image protocols are unreliable under tmux, so leave `images: null`.
	if (process.env["TMUX"] || term.startsWith("tmux")) {
		return { images: null, trueColor: hasTrueColorHint, hyperlinks: tmuxForwardsHyperlink() };
	}

	// screen does not forward OSC 8 hyperlinks, so keep them off there.
	if (term.startsWith("screen")) {
		return { images: null, trueColor: hasTrueColorHint, hyperlinks: false };
	}

	// Orca supports Kitty graphics but only advertises it through ORCA_IMAGE_PROTOCOL. Require
	// both signals so Orca releases predating that advertisement keep the text fallback instead
	// of reserving image rows that nothing renders.
	if (termProgram === "orca" && process.env["ORCA_IMAGE_PROTOCOL"] === "kitty") {
		return { images: "kitty", trueColor: true, hyperlinks: true };
	}

	if (process.env["KITTY_WINDOW_ID"] || termProgram === "kitty") {
		return { images: "kitty", trueColor: true, hyperlinks: true };
	}

	if (termProgram === "ghostty" || term.includes("ghostty") || process.env["GHOSTTY_RESOURCES_DIR"]) {
		return { images: "kitty", trueColor: true, hyperlinks: true };
	}

	if (process.env["WEZTERM_PANE"] || termProgram === "wezterm") {
		return { images: "kitty", trueColor: true, hyperlinks: true };
	}

	// Warp supports the Kitty graphics protocol and OSC 8 hyperlinks.
	if (termProgram === "warpterminal" || process.env["WARP_SESSION_ID"] || process.env["WARP_TERMINAL_SESSION_UUID"]) {
		return { images: "kitty", trueColor: true, hyperlinks: true };
	}

	if (process.env["ITERM_SESSION_ID"] || termProgram === "iterm.app") {
		return { images: "iterm2", trueColor: true, hyperlinks: true };
	}

	if (process.env["WT_SESSION"]) {
		// Windows Terminal 1.22+ renders sixel and its ConPTY passes the DCS
		// through from client applications. Older terminals on Windows fall
		// through to the platform default below.
		return { images: "sixel", trueColor: true, hyperlinks: true };
	}

	if (termProgram === "vscode" || termProgram === "zed") {
		return { images: null, trueColor: true, hyperlinks: true };
	}

	// Alacritty does not set TERM_PROGRAM. It sets TERM=alacritty when its terminfo entry is
	// installed (otherwise xterm-256color) and ALACRITTY_WINDOW_ID on Unix and macOS.
	const isAlacritty =
		termProgram === "alacritty" || term.startsWith("alacritty") || Boolean(process.env["ALACRITTY_WINDOW_ID"]);
	if (isAlacritty) {
		// Alacritty 0.13+ enables the sixel graphics protocol by default.
		return { images: "sixel", trueColor: true, hyperlinks: true };
	}

	// Sixel-capable terminals that identify themselves through TERM.
	if (
		term.startsWith("foot") ||
		term.startsWith("mlterm") ||
		term.startsWith("yaft") ||
		term.startsWith("contour") ||
		term.startsWith("rio") ||
		process.env["MLTERM"]
	) {
		return { images: "sixel", trueColor: true, hyperlinks: true };
	}

	if (terminalEmulator === "jetbrains-jediterm") {
		return { images: null, trueColor: true, hyperlinks: false };
	}

	// Windows Terminal does not always set WT_SESSION, for example when it hosts
	// a cmd.exe launched directly from Win+R. Modern Windows consoles support
	// truecolor; keep hyperlinks off unless we positively detected support above.
	if (isWindowsConsole) {
		return { images: null, trueColor: true, hyperlinks: false };
	}

	// Unknown terminal: be conservative. OSC 8 is rendered invisibly as "just
	// text" on terminals that swallow it, which means the URL disappears from
	// the rendered output. Default to the legacy `text (url)` behavior unless we
	// have positively identified a hyperlink-capable terminal above.
	return { images: null, trueColor: hasTrueColorHint, hyperlinks: false };
}

function parseBooleanCapabilityOverride(value: string | undefined): boolean | undefined {
	return value === "1" ? true : value === "0" ? false : undefined;
}

export function detectCapabilities(tmuxForwardsHyperlink: () => boolean = probeTmuxHyperlinks): TerminalCapabilities {
	const hyperlinks = parseBooleanCapabilityOverride(process.env["PI_HYPERLINKS"]);
	const detected = detectCapabilitiesFromEnvironment(
		hyperlinks === undefined ? tmuxForwardsHyperlink : () => hyperlinks,
	);
	const imageProtocol = process.env["PI_IMAGE_PROTOCOL"]?.toLowerCase();
	const images =
		imageProtocol === "kitty" || imageProtocol === "iterm2"
			? imageProtocol
			: imageProtocol === "none" || imageProtocol === "0"
				? null
				: undefined;
	imagesProtocolGuessed =
		images === undefined && process.env["WT_SESSION"] !== undefined && detected.images === "sixel";
	const trueColor = parseBooleanCapabilityOverride(process.env["PI_TRUE_COLOR"]);
	return {
		...detected,
		...(images !== undefined ? { images } : {}),
		...(trueColor !== undefined ? { trueColor } : {}),
		...(hyperlinks !== undefined ? { hyperlinks } : {}),
	};
}

export function getCapabilities(): TerminalCapabilities {
	if (!cachedCapabilities) {
		const hyperlinks = capabilityOverrides.hyperlinks;
		cachedCapabilities = {
			...detectCapabilities(hyperlinks === undefined ? undefined : () => hyperlinks),
			...capabilityOverrides,
		};
	}
	return cachedCapabilities;
}

export type ImageCapabilityResponse = { kind: "detected"; protocol: ImageProtocol } | { kind: "unsupported" };

/**
 * Parse a terminal reply to the image-capability queries sent at startup
 * (Kitty graphics query `\x1b_Gi=1,a=q,s=1\x1b\\` and DA1 `\x1b[c`).
 * Returns `{ kind: "detected" }` when the reply proves a protocol,
 * `{ kind: "unsupported" }` when the reply explicitly reports no support,
 * and null when the data is not a capability response at all.
 */
export function parseImageCapabilityResponse(data: string): ImageCapabilityResponse | null {
	// Kitty graphics query reply: ESC _ G i=1 ; OK ESC \ (supported) or
	// ESC _ G i=1 ; ENOENT ESC \ (unsupported).
	const kittyMatch = /^\x1b_Gi=1;([A-Z]+)\x1b\\$/.exec(data);
	if (kittyMatch) {
		return kittyMatch[1] === "OK" ? { kind: "detected", protocol: "kitty" } : { kind: "unsupported" };
	}
	// DA1 reply: ESC [ ? <params> c. DEC reports sixel as parameter 4 (VT510
	// DA1); some terminals use 62. Either means sixel is available.
	const da1Match = /^\x1b\[\?([0-9;]*)c$/.exec(data);
	if (da1Match) {
		const params = da1Match[1]!.split(";");
		return params.includes("4") || params.includes("62")
			? { kind: "detected", protocol: "sixel" }
			: { kind: "unsupported" };
	}
	return null;
}

export function resetCapabilitiesCache(): void {
	cachedCapabilities = null;
	capabilitiesExplicitlySet = false;
	imagesProtocolGuessed = false;
}

/** Override selected auto-detected capabilities. */
export function setCapabilityOverrides(overrides: Partial<TerminalCapabilities>): void {
	if (
		capabilityOverrides.images === overrides.images &&
		capabilityOverrides.trueColor === overrides.trueColor &&
		capabilityOverrides.hyperlinks === overrides.hyperlinks
	) {
		return;
	}
	capabilityOverrides = { ...overrides };
	cachedCapabilities = null;
	imagesProtocolGuessed = false;
}

/** Override the cached capabilities. Useful in tests to exercise both code paths. */
export function setCapabilities(caps: TerminalCapabilities): void {
	cachedCapabilities = caps;
	capabilitiesExplicitlySet = true;
	imagesProtocolGuessed = false;
}

/**
 * True when the capabilities cache was set explicitly via
 * {@link setCapabilities} (tests, alt-screen temporary overrides) rather
 * than derived from the environment. Callers that probe the terminal
 * dynamically (the startup image-capability query) must skip the probe when
 * the cache was explicitly pinned.
 */
export function isCapabilitiesExplicitlySet(): boolean {
	return capabilitiesExplicitlySet;
}

const KITTY_PREFIX = "\x1b_G";
const ITERM2_PREFIX = "\x1b]1337;File=";
// Sixel arrives as a DCS string whose parameters carry the aspect ratio and
// background select, so match the introducer rather than a fixed prefix.
const SIXEL_DCS = /\x1bP[0-9;]*q/;
const SIXEL_DCS_START = /^\x1bP[0-9;]*q/;

export function isImageLine(line: string): boolean {
	// Fast path: sequence at line start (single-row images)
	if (line.startsWith(KITTY_PREFIX) || line.startsWith(ITERM2_PREFIX) || SIXEL_DCS_START.test(line)) {
		return true;
	}
	// Slow path: sequence elsewhere (multi-row images have cursor-up prefix)
	return line.includes(KITTY_PREFIX) || line.includes(ITERM2_PREFIX) || SIXEL_DCS.test(line);
}

/**
 * Cells covered by the image placement on an image line. Rows are relative to the line; columns are
 * absolute, with `endCol` exclusive and `Infinity` when the image width cannot be read.
 */
export interface ImageLineExtent {
	firstRow: number;
	lastRow: number;
	startCol: number;
	endCol: number;
}

/**
 * Return the cells an image line draws over. Kitty places the image at the line and extends it
 * downward; iTerm2 lines move the cursor up before drawing, so the image ends at the line.
 */
export function getImageLineExtent(line: string): ImageLineExtent | undefined {
	const kittyStart = line.indexOf(KITTY_PREFIX);
	if (kittyStart !== -1) {
		const controls = /\x1b_G([^;]*);/.exec(line)?.[1] ?? "";
		const columnValue = /(?:^|,)c=(\d+)(?:,|$)/.exec(controls)?.[1];
		const columns =
			columnValue === undefined
				? getRegisteredKittyImageMetadataFromControls(controls)?.columns
				: Number.parseInt(columnValue, 10);
		const startCol = visibleWidth(line.slice(0, kittyStart));
		const rows = getKittyImagePlacementRows(line) ?? 1;
		return { firstRow: 0, lastRow: rows - 1, startCol, endCol: startCol + (columns ?? Infinity) };
	}
	const iterm2Start = line.indexOf(ITERM2_PREFIX);
	if (iterm2Start === -1) return undefined;
	const before = line.slice(0, iterm2Start);
	const moveUp = /\x1b\[(\d+)A$/.exec(before);
	// Only a plain cell count is a known width; `auto`, pixel and percent widths depend on the image.
	const columnValue = /[;=]width=(\d+)[;:]/.exec(line.slice(iterm2Start))?.[1];
	// visibleWidth counts the cursor-up sequence as text, so measure only what precedes it.
	const startCol = visibleWidth(moveUp ? before.slice(0, moveUp.index) : before);
	return {
		firstRow: moveUp ? -Number.parseInt(moveUp[1]!, 10) : 0,
		lastRow: 0,
		startCol,
		endCol: startCol + (columnValue === undefined ? Infinity : Number.parseInt(columnValue, 10)),
	};
}

/** Remove Kitty and iTerm2 image sequences, including iTerm2's cursor-up prefix, keeping the text. */
export function stripImageSequences(line: string): string {
	return line.replace(/\x1b_G[^\x1b]*\x1b\\/g, "").replace(/(?:\x1b\[\d+A)?\x1b\]1337;File=[^\x07]*\x07/g, "");
}

/**
 * Generate a random image ID for Kitty graphics protocol.
 * Uses random IDs to avoid collisions between different module instances
 * (e.g., main app vs extensions).
 */
export function allocateImageId(): number {
	// Use random ID in range [1, 0xffffffff] to avoid collisions
	return Math.floor(Math.random() * 0xfffffffe) + 1;
}

export function encodeKitty(
	base64Data: string,
	options: {
		columns?: number;
		rows?: number;
		imageId?: number;
		/** Whether Kitty should apply its default cursor movement after placement. Default: true. */
		moveCursor?: boolean;
	} = {},
): string {
	const CHUNK_SIZE = 4096;

	const params: string[] = ["a=T", "f=100", "q=2"];

	if (options.moveCursor === false) params.push("C=1");
	if (options.columns) params.push(`c=${options.columns}`);
	if (options.rows) params.push(`r=${options.rows}`);
	if (options.imageId) params.push(`i=${options.imageId}`);

	if (base64Data.length <= CHUNK_SIZE) {
		return `\x1b_G${params.join(",")};${base64Data}\x1b\\`;
	}

	const chunks: string[] = [];
	let offset = 0;
	let isFirst = true;

	while (offset < base64Data.length) {
		const chunk = base64Data.slice(offset, offset + CHUNK_SIZE);
		const isLast = offset + CHUNK_SIZE >= base64Data.length;

		if (isFirst) {
			chunks.push(`\x1b_G${params.join(",")},m=1;${chunk}\x1b\\`);
			isFirst = false;
		} else if (isLast) {
			chunks.push(`\x1b_Gm=0;${chunk}\x1b\\`);
		} else {
			chunks.push(`\x1b_Gm=1;${chunk}\x1b\\`);
		}

		offset += CHUNK_SIZE;
	}

	return chunks.join("");
}

/**
 * Delete a Kitty graphics image by ID.
 * Uses uppercase 'I' to also free the image data.
 */
export function deleteKittyImage(imageId: number): string {
	return `\x1b_Ga=d,d=I,i=${imageId},q=2\x1b\\`;
}

/**
 * Delete all visible Kitty graphics images.
 * Uses uppercase 'A' to also free the image data.
 */
export function deleteAllKittyImages(): string {
	return "\x1b_Ga=d,d=A,q=2\x1b\\";
}

/** Delete all visible Kitty placements while retaining their uploaded image data. */
export function deleteAllKittyPlacements(): string {
	return "\x1b_Ga=d,d=a,q=2\x1b\\";
}

export function encodeITerm2(
	base64Data: string,
	options: {
		width?: number | string;
		height?: number | string;
		name?: string;
		preserveAspectRatio?: boolean;
		inline?: boolean;
	} = {},
): string {
	const params: string[] = [
		`inline=${options.inline !== false ? 1 : 0}`,
		`size=${Buffer.byteLength(base64Data, "base64")}`,
	];

	if (options.width !== undefined) params.push(`width=${options.width}`);
	if (options.height !== undefined) params.push(`height=${options.height}`);
	if (options.name) {
		const nameBase64 = Buffer.from(options.name).toString("base64");
		params.push(`name=${nameBase64}`);
	}
	if (options.preserveAspectRatio === false) {
		params.push("preserveAspectRatio=0");
	}

	return `\x1b]1337;File=${params.join(";")}:${base64Data}\x07`;
}

export interface ImageCellSize {
	columns: number;
	rows: number;
}

export interface KittyImageMetadata extends ImageCellSize {
	imageId: number;
	widthPx: number;
	heightPx: number;
}

interface RegisteredKittyImageMetadata extends KittyImageMetadata {
	transmissionGeneration: number;
}

export interface KittyImagePlacement {
	imageId: number;
	transmissionGeneration: number;
	transmissionBytes: number;
	estimatedDecodedBytes: number;
	sequence: string;
	replacementLine: string;
}

const kittyImageMetadata = new Map<number, RegisteredKittyImageMetadata>();
let kittyTransmissionGeneration = 0;
// Tallest registered image. Bounds backward searches for image lines above a
// viewport: no image line further up than this can reach into it.
let maxKittyImageRows = 0;

export function registerKittyImageMetadata(metadata: KittyImageMetadata): void {
	kittyTransmissionGeneration += 1;
	maxKittyImageRows = Math.max(maxKittyImageRows, metadata.rows);
	kittyImageMetadata.delete(metadata.imageId);
	kittyImageMetadata.set(metadata.imageId, {
		...metadata,
		transmissionGeneration: kittyTransmissionGeneration,
	});
	if (kittyImageMetadata.size > 1000) {
		const oldestImageId = kittyImageMetadata.keys().next().value;
		if (oldestImageId !== undefined) kittyImageMetadata.delete(oldestImageId);
	}
}

/** Return the row height of the tallest Kitty image registered so far. */
export function getMaxKittyImageRows(): number {
	return maxKittyImageRows;
}

function getRegisteredKittyImageMetadataFromControls(controls: string): RegisteredKittyImageMetadata | undefined {
	const imageId = /(?:^|,)i=(\d+)(?:,|$)/.exec(controls)?.[1];
	return imageId === undefined ? undefined : kittyImageMetadata.get(Number.parseInt(imageId, 10));
}

function getExplicitKittyImageRows(controls: string): number | undefined {
	const value = /(?:^|,)r=(\d+)(?:,|$)/.exec(controls)?.[1];
	if (value === undefined) return undefined;
	const rows = Number.parseInt(value, 10);
	return rows > 0 ? rows : undefined;
}

/** Read the number of rows covered by an image placement without scanning its payload. */
export function getKittyImagePlacementRows(line: string): number | undefined {
	const controls = /\x1b_G([^;]*);/.exec(line)?.[1];
	if (controls === undefined) return undefined;
	const explicitRows = getExplicitKittyImageRows(controls);
	if (explicitRows !== undefined) return explicitRows;
	return getRegisteredKittyImageMetadataFromControls(controls)?.rows;
}
function getRegisteredKittyImageMetadata(line: string): RegisteredKittyImageMetadata | undefined {
	const controls = /\x1b_G([^;]*);/.exec(line)?.[1];
	if (!controls) return undefined;
	const imageId = /(?:^|,)i=(\d+)(?:,|$)/.exec(controls)?.[1];
	return imageId === undefined ? undefined : kittyImageMetadata.get(Number.parseInt(imageId, 10));
}

export function getKittyImageMetadata(line: string): KittyImageMetadata | undefined {
	const metadata = getRegisteredKittyImageMetadata(line);
	if (!metadata) return undefined;
	return {
		imageId: metadata.imageId,
		columns: metadata.columns,
		rows: metadata.rows,
		widthPx: metadata.widthPx,
		heightPx: metadata.heightPx,
	};
}

const KITTY_PLACEMENT_CONTROL_KEYS = new Set([
	"i",
	"p",
	"x",
	"y",
	"w",
	"h",
	"X",
	"Y",
	"c",
	"r",
	"C",
	"U",
	"z",
	"P",
	"Q",
	"H",
	"V",
]);

/** Build a placement-only command for an image line emitted by {@link renderImage}. */
export function getKittyImagePlacement(line: string): KittyImagePlacement | undefined {
	const match = /\x1b_G([^;]*);/.exec(line);
	const metadata = getRegisteredKittyImageMetadata(line);
	if (!match || !metadata) return undefined;

	let commandStart = match.index;
	let commandControls = match[1]!;
	let transmissionEnd: number;
	while (true) {
		const terminator = line.indexOf("\x1b\\", commandStart + KITTY_PREFIX.length);
		if (terminator === -1) return undefined;
		transmissionEnd = terminator + 2;
		if (!/(?:^|,)m=1(?:,|$)/.test(commandControls)) break;
		commandStart = transmissionEnd;
		if (!line.startsWith(KITTY_PREFIX, commandStart)) return undefined;
		const controlsEnd = line.indexOf(";", commandStart + KITTY_PREFIX.length);
		if (controlsEnd === -1) return undefined;
		commandControls = line.slice(commandStart + KITTY_PREFIX.length, controlsEnd);
	}

	const controls = match[1]!
		.split(",")
		.filter((control) => KITTY_PLACEMENT_CONTROL_KEYS.has(control.split("=", 1)[0] ?? ""));
	const sequence = `\x1b_Ga=p,q=2,${controls.join(",")}\x1b\\`;
	return {
		imageId: metadata.imageId,
		transmissionGeneration: metadata.transmissionGeneration,
		transmissionBytes: transmissionEnd - match.index,
		estimatedDecodedBytes: metadata.widthPx * metadata.heightPx * 4,
		sequence,
		replacementLine: `${line.slice(0, match.index)}${sequence}${line.slice(transmissionEnd)}`,
	};
}

export function cropKittyImageLine(line: string, hiddenRows: number, visibleRows: number): string {
	const metadata = getKittyImageMetadata(line);
	const match = /\x1b_G([^;]*);/.exec(line);
	if (!metadata || !match || hiddenRows < 0 || hiddenRows >= metadata.rows || visibleRows <= 0) return line;
	const croppedRows = Math.min(visibleRows, metadata.rows - hiddenRows);
	if (hiddenRows === 0 && croppedRows === metadata.rows) return line;
	const sourceY = Math.floor((metadata.heightPx * hiddenRows) / metadata.rows);
	const sourceEnd = Math.ceil((metadata.heightPx * (hiddenRows + croppedRows)) / metadata.rows);
	const sourceHeight = Math.max(1, Math.min(metadata.heightPx, sourceEnd) - sourceY);
	const controls = match[1]!.split(",").filter((control) => !/^[yhr]=/.test(control));
	controls.push(`y=${sourceY}`, `h=${sourceHeight}`, `r=${croppedRows}`);
	return `${line.slice(0, match.index)}\x1b_G${controls.join(",")};${line.slice(match.index + match[0].length)}`;
}

export function calculateImageCellSize(
	imageDimensions: ImageDimensions,
	maxWidthCells: number,
	maxHeightCells?: number,
	cellDimensions: CellDimensions = { widthPx: 9, heightPx: 18 },
): ImageCellSize {
	const maxWidth = Math.max(1, Math.floor(maxWidthCells));
	const maxHeight = maxHeightCells === undefined ? undefined : Math.max(1, Math.floor(maxHeightCells));
	const imageWidth = Math.max(1, imageDimensions.widthPx);
	const imageHeight = Math.max(1, imageDimensions.heightPx);

	const widthScale = (maxWidth * cellDimensions.widthPx) / imageWidth;
	const heightScale = maxHeight === undefined ? widthScale : (maxHeight * cellDimensions.heightPx) / imageHeight;
	const scale = Math.min(widthScale, heightScale);

	const scaledWidthPx = imageWidth * scale;
	const scaledHeightPx = imageHeight * scale;
	const columns = Math.ceil(scaledWidthPx / cellDimensions.widthPx);
	const rows = Math.ceil(scaledHeightPx / cellDimensions.heightPx);

	return {
		columns: Math.max(1, Math.min(maxWidth, columns)),
		rows: Math.max(1, maxHeight === undefined ? rows : Math.min(maxHeight, rows)),
	};
}

export function calculateImageRows(
	imageDimensions: ImageDimensions,
	targetWidthCells: number,
	cellDimensions: CellDimensions = { widthPx: 9, heightPx: 18 },
): number {
	return calculateImageCellSize(imageDimensions, targetWidthCells, undefined, cellDimensions).rows;
}

/**
 * Decode only the first `byteLength` bytes of a base64 payload. Every
 * dimension header sits at the start of its format, and reading a few header
 * bytes must not decode a multi-megabyte image.
 */
function decodeBase64Prefix(base64Data: string, byteLength: number): Buffer {
	const chars = Math.ceil(byteLength / 3) * 4;
	return Buffer.from(base64Data.slice(0, chars), "base64");
}

export function getPngDimensions(base64Data: string): ImageDimensions | null {
	try {
		const buffer = decodeBase64Prefix(base64Data, 24);

		if (buffer.length < 24) {
			return null;
		}

		if (buffer[0] !== 0x89 || buffer[1] !== 0x50 || buffer[2] !== 0x4e || buffer[3] !== 0x47) {
			return null;
		}

		const width = buffer.readUInt32BE(16);
		const height = buffer.readUInt32BE(20);

		return { widthPx: width, heightPx: height };
	} catch {
		return null;
	}
}

export function getJpegDimensions(base64Data: string): ImageDimensions | null {
	try {
		const head = decodeBase64Prefix(base64Data, 2);
		if (head.length < 2 || head[0] !== 0xff || head[1] !== 0xd8) {
			return null;
		}

		// The SOF marker can sit behind arbitrarily large APP segments (EXIF), so
		// grow the decoded window instead of decoding the whole payload up front.
		const STEP_BYTES = 64 * 1024;
		for (let want = STEP_BYTES; ; want += STEP_BYTES) {
			const buffer = decodeBase64Prefix(base64Data, want);
			const scan = scanJpegSegments(buffer);
			if (scan.kind === "found") return scan.dimensions;
			if (scan.kind === "invalid" || buffer.length < want) return null;
		}
	} catch {
		return null;
	}
}

function scanJpegSegments(
	buffer: Buffer,
): { kind: "found"; dimensions: ImageDimensions } | { kind: "invalid" } | { kind: "need-more" } {
	let offset = 2;
	while (offset < buffer.length - 9) {
		if (buffer[offset] !== 0xff) {
			offset++;
			continue;
		}

		const marker = buffer[offset + 1]!;

		if (marker >= 0xc0 && marker <= 0xc2) {
			return {
				kind: "found",
				dimensions: {
					heightPx: buffer.readUInt16BE(offset + 5),
					widthPx: buffer.readUInt16BE(offset + 7),
				},
			};
		}

		if (offset + 3 >= buffer.length) {
			return { kind: "need-more" };
		}
		const length = buffer.readUInt16BE(offset + 2);
		if (length < 2) {
			return { kind: "invalid" };
		}
		offset += 2 + length;
	}
	return { kind: "need-more" };
}

export function getGifDimensions(base64Data: string): ImageDimensions | null {
	try {
		const buffer = decodeBase64Prefix(base64Data, 10);

		if (buffer.length < 10) {
			return null;
		}

		const sig = buffer.slice(0, 6).toString("ascii");
		if (sig !== "GIF87a" && sig !== "GIF89a") {
			return null;
		}

		const width = buffer.readUInt16LE(6);
		const height = buffer.readUInt16LE(8);

		return { widthPx: width, heightPx: height };
	} catch {
		return null;
	}
}

export function getWebpDimensions(base64Data: string): ImageDimensions | null {
	try {
		const buffer = decodeBase64Prefix(base64Data, 30);

		if (buffer.length < 30) {
			return null;
		}

		const riff = buffer.slice(0, 4).toString("ascii");
		const webp = buffer.slice(8, 12).toString("ascii");
		if (riff !== "RIFF" || webp !== "WEBP") {
			return null;
		}

		const chunk = buffer.slice(12, 16).toString("ascii");
		if (chunk === "VP8 ") {
			if (buffer.length < 30) return null;
			const width = buffer.readUInt16LE(26) & 0x3fff;
			const height = buffer.readUInt16LE(28) & 0x3fff;
			return { widthPx: width, heightPx: height };
		} else if (chunk === "VP8L") {
			if (buffer.length < 25) return null;
			const bits = buffer.readUInt32LE(21);
			const width = (bits & 0x3fff) + 1;
			const height = ((bits >> 14) & 0x3fff) + 1;
			return { widthPx: width, heightPx: height };
		} else if (chunk === "VP8X") {
			if (buffer.length < 30) return null;
			const width = (buffer[24]! | (buffer[25]! << 8) | (buffer[26]! << 16)) + 1;
			const height = (buffer[27]! | (buffer[28]! << 8) | (buffer[29]! << 16)) + 1;
			return { widthPx: width, heightPx: height };
		}

		return null;
	} catch {
		return null;
	}
}

export function getImageDimensions(base64Data: string, mimeType: string): ImageDimensions | null {
	if (mimeType === "image/png") {
		return getPngDimensions(base64Data);
	}
	if (mimeType === "image/jpeg") {
		return getJpegDimensions(base64Data);
	}
	if (mimeType === "image/gif") {
		return getGifDimensions(base64Data);
	}
	if (mimeType === "image/webp") {
		return getWebpDimensions(base64Data);
	}
	return null;
}

export interface SixelEncodeOptions {
	maxWidthCells?: number;
	maxHeightCells?: number;
}

const SIXEL_CUBE_STEP = 51;
const SIXEL_GRAY_BASE = 8;
const SIXEL_GRAY_STEP = 10;

/**
 * Quantize an RGB triple to the fixed 240-color sixel palette
 * (6x6x6 RGB cube + 24-step grayscale ramp), returning the palette index.
 */
function quantizeSixelColor(r: number, g: number, b: number): number {
	const ri = Math.min(5, Math.round((r / 255) * 5));
	const gi = Math.min(5, Math.round((g / 255) * 5));
	const bi = Math.min(5, Math.round((b / 255) * 5));
	const cubeIndex = 36 * ri + 6 * gi + bi;
	const cubeR = ri * SIXEL_CUBE_STEP;
	const cubeG = gi * SIXEL_CUBE_STEP;
	const cubeB = bi * SIXEL_CUBE_STEP;
	const cubeDist = (r - cubeR) ** 2 + (g - cubeG) ** 2 + (b - cubeB) ** 2;

	const lum = 0.299 * r + 0.587 * g + 0.114 * b;
	const grayStep = Math.max(0, Math.min(23, Math.round((lum - SIXEL_GRAY_BASE) / SIXEL_GRAY_STEP)));
	const gray = SIXEL_GRAY_BASE + grayStep * SIXEL_GRAY_STEP;
	const grayDist = (r - gray) ** 2 + (g - gray) ** 2 + (b - gray) ** 2;

	return grayDist < cubeDist ? 216 + grayStep : cubeIndex;
}

/** Sixel palette color values are 0-100 percentages, not 0-255. */
function sixelPercent(value: number): number {
	return Math.round((value / 255) * 100);
}

/** Build the `#<i>;2;<r>;<g>;<b>` palette definition for the fixed 240 colors. */
function buildSixelPalette(): string {
	let out = "";
	for (let r = 0; r < 6; r++) {
		for (let g = 0; g < 6; g++) {
			for (let b = 0; b < 6; b++) {
				const idx = 36 * r + 6 * g + b;
				// (channel * 51 / 255) * 100 == channel * 20
				out += `#${idx};2;${r * 20};${g * 20};${b * 20}`;
			}
		}
	}
	for (let i = 0; i < 24; i++) {
		const idx = 216 + i;
		const v = sixelPercent(SIXEL_GRAY_BASE + i * SIXEL_GRAY_STEP);
		out += `#${idx};2;${v};${v};${v}`;
	}
	return out;
}

/**
 * Encode RGBA8888 pixels as a sixel graphics sequence.
 *
 * The image is downscaled (nearest-neighbor) to fit `maxWidthCells` /
 * `maxHeightCells` terminal cells using the current cell dimensions, then
 * quantized to the fixed 240-color palette. The caller is responsible for
 * decoding the image to pixels (pi-tui itself has no decoder); pass the
 * decoded buffer through `ImageOptions.pixels` when the terminal speaks
 * sixel.
 */
export function encodeSixel(
	pixels: Uint8Array,
	widthPx: number,
	heightPx: number,
	options: SixelEncodeOptions = {},
): string {
	const cell = getCellDimensions();
	const size = calculateImageCellSize({ widthPx, heightPx }, options.maxWidthCells ?? 80, options.maxHeightCells, cell);
	const targetW = Math.max(1, size.columns * cell.widthPx);
	// Round down to a whole number of sixel rows so the terminal advances
	// exactly `size.rows` text rows, which is what the caller reserved.
	const targetH = Math.max(6, Math.floor((size.rows * cell.heightPx) / 6) * 6);
	const bands = targetH / 6;

	// P2=1 asks for a transparent background and the raster attributes declare a
	// 1:1 pixel aspect. Omitting both makes Windows Terminal fall back to an
	// opaque background fill and a 2:1 aspect, which doubles the image height and
	// paints a black block over the rest of the page.
	const parts: string[] = ["\x1bP0;1q", '"1;1', buildSixelPalette()];
	for (let band = 0; band < bands; band++) {
		if (band > 0) parts.push("-");
		// Sample the band: one quantized color per (column, row-in-band).
		// Row colors are stored column-major so the emit pass below can read
		// a full pixel column contiguously.
		const colors: number[] = [];
		const colorsPresent = new Set<number>();
		for (let tx = 0; tx < targetW; tx++) {
			const sx = Math.min(widthPx - 1, Math.floor((tx * widthPx) / targetW));
			for (let bit = 0; bit < 6; bit++) {
				const ty = band * 6 + bit;
				if (ty >= targetH) {
					colors.push(-1);
					continue;
				}
				const sy = Math.min(heightPx - 1, Math.floor((ty * heightPx) / targetH));
				const offset = (sy * widthPx + sx) * 4;
				const color = quantizeSixelColor(pixels[offset] ?? 0, pixels[offset + 1] ?? 0, pixels[offset + 2] ?? 0);
				colors.push(color);
				colorsPresent.add(color);
			}
		}
		// One sixel char paints one pixel column across the band's 6 rows in
		// the currently selected color (bit 0 = topmost row), so emit one
		// `#<color>` run over all columns per color present in the band. The pen
		// keeps advancing across runs, so every run after the first has to be
		// preceded by a graphics carriage return to get back to column zero.
		let firstColor = true;
		for (const color of colorsPresent) {
			if (!firstColor) parts.push("$");
			firstColor = false;
			parts.push(`#${color}`);
			for (let tx = 0; tx < targetW; tx++) {
				let bits = 0;
				for (let bit = 0; bit < 6; bit++) {
					if (colors[tx * 6 + bit] === color) bits |= 1 << bit;
				}
				parts.push(String.fromCharCode(63 + bits));
			}
		}
	}
	parts.push("\x1b\\");
	return parts.join("");
}

export function renderImage(
	base64Data: string,
	imageDimensions: ImageDimensions,
	options: ImageRenderOptions = {},
): { sequence: string; columns: number; rows: number; imageId?: number } | null {
	const caps = getCapabilities();

	if (!caps.images) {
		return null;
	}

	const maxWidth = options.maxWidthCells ?? 80;
	const size = calculateImageCellSize(imageDimensions, maxWidth, options.maxHeightCells, getCellDimensions());

	if (caps.images === "kitty") {
		if (options.imageId !== undefined) {
			registerKittyImageMetadata({
				imageId: options.imageId,
				columns: size.columns,
				rows: size.rows,
				widthPx: imageDimensions.widthPx,
				heightPx: imageDimensions.heightPx,
			});
		}
		const sequence = encodeKitty(base64Data, {
			columns: size.columns,
			rows: size.rows,
			imageId: options.imageId,
			moveCursor: options.moveCursor,
		});
		return { sequence, columns: size.columns, rows: size.rows, imageId: options.imageId };
	}

	if (caps.images === "iterm2") {
		const sequence = encodeITerm2(base64Data, {
			width: size.columns,
			height: "auto",
			preserveAspectRatio: options.preserveAspectRatio ?? true,
		});
		return { sequence, columns: size.columns, rows: size.rows };
	}

	return null;
}

/** Longest URL that {@link hyperlink} wraps in an OSC 8 sequence. Real links are far shorter. */
const MAX_HYPERLINK_URL_LENGTH = 8192;

/**
 * Wrap text in an OSC 8 hyperlink sequence.
 * The text is rendered as a clickable hyperlink in terminals that support OSC 8
 * (Ghostty, Kitty, WezTerm, iTerm2, VSCode, and others).
 * In terminals that do not support OSC 8, the escape sequences are ignored
 * and only the plain text is displayed.
 *
 * URLs longer than {@link MAX_HYPERLINK_URL_LENGTH} are not linked: wrapping re-opens the link on
 * every line with the full URL, so a multi-megabyte URL would grow memory quadratically.
 *
 * @param text - The visible text to display
 * @param url - The URL to link to
 */
export function hyperlink(text: string, url: string): string {
	if (url.length > MAX_HYPERLINK_URL_LENGTH) {
		return text;
	}
	// The URL lands inside the OSC 8 payload: a control byte there (BEL, ESC,
	// CR) would close the sequence early and let the text emit a sequence of
	// its own. Sanitizing keeps the link clickable with a mangled URL rather
	// than turning model output into terminal input.
	return `\x1b]8;;${sanitizeTerminalPayload(url)}\x1b\\${text}\x1b]8;;\x1b\\`;
}

/** Shorten home-prefixed absolute paths to ~/... for compact display. */
function shortenImagePath(filename: string): string {
	const home = homedir();
	if (home && (filename === home || filename.startsWith(`${home}/`) || filename.startsWith(`${home}\\`))) {
		return `~${filename.slice(home.length)}`;
	}
	return filename;
}

/**
 * Text fallback when the terminal cannot render inline images.
 * Absolute paths are shown shortened (~/...) and, when OSC 8 hyperlinks are
 * available, linked to file:// so the full path remains openable.
 */
export function imageFallback(mimeType: string, dimensions?: ImageDimensions, filename?: string): string {
	const parts: string[] = [];
	if (filename) {
		const display = shortenImagePath(filename);
		if (getCapabilities().hyperlinks && isAbsolute(filename)) {
			parts.push(hyperlink(display, pathToFileURL(filename).href));
		} else {
			parts.push(display);
		}
	}
	parts.push(`[${mimeType}]`);
	if (dimensions) parts.push(`${dimensions.widthPx}x${dimensions.heightPx}`);
	return `[Image: ${parts.join(" ")}]`;
}
