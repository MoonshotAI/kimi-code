import type { IUnicodeVersionProvider, Terminal as XtermTerminalType } from "@xterm/headless";
import xterm from "@xterm/headless";
import type { Terminal } from "../src/terminal.ts";
import { getGraphemeSegmenter, visibleWidth } from "../src/utils.ts";

// Extract Terminal class from the module
const XtermTerminal = xterm.Terminal;

export interface VirtualTerminalOptions {
	/**
	 * Put each grapheme in one cell group sized by visibleWidth(), as terminals with grapheme clustering do.
	 * Without it xterm uses Unicode 6 widths: one cell per emoji and one cell group per code point.
	 */
	readonly matchVisibleWidth?: boolean;
	/** Add up the widths of code points as Terminal.app does, which leaves ⚠️ one column wide where visibleWidth() says two. */
	readonly terminalAppWidths?: boolean;
}

/** What one cell shows. Color modes: 0 default, 1 16-color palette, 2 256-color palette, 3 RGB. */
export interface VirtualTerminalCell {
	readonly chars: string;
	readonly width: number;
	readonly fgMode: number;
	readonly fg: number;
	readonly bgMode: number;
	readonly bg: number;
	readonly bold: boolean;
	readonly dim: boolean;
	readonly italic: boolean;
	readonly underline: boolean;
	readonly blink: boolean;
	readonly inverse: boolean;
	readonly invisible: boolean;
	readonly strikethrough: boolean;
}

/**
 * Virtual terminal for testing using xterm.js for accurate terminal emulation
 */
export class VirtualTerminal implements Terminal {
	private xterm: XtermTerminalType;
	private inputHandler?: (data: string) => void;
	private resizeHandler?: () => void;
	private _columns: number;
	private _rows: number;

	constructor(columns = 80, rows = 24, options: VirtualTerminalOptions = {}) {
		this._columns = columns;
		this._rows = rows;

		// Create xterm instance with specified dimensions
		this.xterm = new XtermTerminal({
			cols: columns,
			rows: rows,
			// Disable all interactive features for testing
			disableStdin: true,
			allowProposedApi: true,
		});
		if (options.matchVisibleWidth || options.terminalAppWidths) {
			const provider = options.terminalAppWidths ? createTerminalAppProvider() : createVisibleWidthProvider();
			this.xterm.unicode.register(provider);
			this.xterm.unicode.activeVersion = provider.version;
		}
	}

	start(onInput: (data: string) => void, onResize: () => void): void {
		this.inputHandler = onInput;
		this.resizeHandler = onResize;
		// Enable bracketed paste mode for consistency with ProcessTerminal
		this.xterm.write("\x1b[?2004h");
	}

	async drainInput(_maxMs?: number, _idleMs?: number): Promise<void> {
		// No-op for virtual terminal - no stdin to drain
	}

	stop(): void {
		// Disable bracketed paste mode
		this.xterm.write("\x1b[?2004l");
		this.inputHandler = undefined;
		this.resizeHandler = undefined;
	}

	write(data: string): void {
		this.xterm.write(data);
	}

	get columns(): number {
		return this._columns;
	}

	get rows(): number {
		return this._rows;
	}

	get kittyProtocolActive(): boolean {
		// Virtual terminal always reports Kitty protocol as active for testing
		return true;
	}

	moveBy(lines: number): void {
		if (lines > 0) {
			// Move down
			this.xterm.write(`\x1b[${lines}B`);
		} else if (lines < 0) {
			// Move up
			this.xterm.write(`\x1b[${-lines}A`);
		}
		// lines === 0: no movement
	}

	hideCursor(): void {
		this.xterm.write("\x1b[?25l");
	}

	showCursor(): void {
		this.xterm.write("\x1b[?25h");
	}

	clearLine(): void {
		this.xterm.write("\x1b[K");
	}

	clearFromCursor(): void {
		this.xterm.write("\x1b[J");
	}

	clearScreen(): void {
		this.xterm.write("\x1b[2J\x1b[H"); // Clear screen and move to home (1,1)
	}

	setTitle(title: string): void {
		// OSC 0;title BEL - set terminal window title
		this.xterm.write(`\x1b]0;${title}\x07`);
	}

	setProgress(_active: boolean): void {}

	// Test-specific methods not in Terminal interface

	/**
	 * Simulate keyboard input
	 */
	sendInput(data: string): void {
		if (this.inputHandler) {
			this.inputHandler(data);
		}
	}

	onReply(listener: (data: string) => void): () => void {
		this.xterm.options.disableStdin = false;
		const subscription = this.xterm.onData(listener);
		return () => subscription.dispose();
	}

	/**
	 * Resize the terminal
	 */
	resize(columns: number, rows: number): void {
		this._columns = columns;
		this._rows = rows;
		this.xterm.resize(columns, rows);
		if (this.resizeHandler) {
			this.resizeHandler();
		}
	}

	/**
	 * Wait for all pending writes to complete. Viewport and scroll buffer will be updated.
	 */
	async flush(): Promise<void> {
		// Write an empty string to ensure all previous writes are flushed
		return new Promise<void>((resolve) => {
			this.xterm.write("", () => resolve());
		});
	}

	/**
	 * Flush and get viewport - convenience method for tests
	 */
	async flushAndGetViewport(): Promise<string[]> {
		await this.flush();
		return this.getViewport();
	}

	/**
	 * Whether the terminal shows its alternate screen buffer, as after ESC[?1049h
	 */
	isAlternateScreen(): boolean {
		return this.xterm.buffer.active.type === "alternate";
	}

	/**
	 * Get the visible viewport (what's currently on screen)
	 * Note: You should use getViewportAfterWrite() for testing after writing data
	 */
	getViewport(): string[] {
		const lines: string[] = [];
		const buffer = this.xterm.buffer.active;

		// Get only the visible lines (viewport)
		for (let i = 0; i < this.xterm.rows; i++) {
			const line = buffer.getLine(buffer.viewportY + i);
			if (line) {
				lines.push(line.translateToString(true));
			} else {
				lines.push("");
			}
		}

		return lines;
	}

	/**
	 * Get the entire scroll buffer
	 */
	getScrollBuffer(): string[] {
		const lines: string[] = [];
		const buffer = this.xterm.buffer.active;

		// Get all lines in the buffer (including scrollback)
		for (let i = 0; i < buffer.length; i++) {
			const line = buffer.getLine(i);
			if (line) {
				lines.push(line.translateToString(true));
			} else {
				lines.push("");
			}
		}

		return lines;
	}

	/**
	 * Clear the terminal viewport
	 */
	clear(): void {
		this.xterm.clear();
	}

	/**
	 * Reset the terminal completely
	 */
	reset(): void {
		this.xterm.reset();
	}

	/**
	 * Get cursor position
	 */
	getCursorPosition(): { x: number; y: number } {
		const buffer = this.xterm.buffer.active;
		return {
			x: buffer.cursorX,
			y: buffer.cursorY,
		};
	}

	/** Read a viewport cell. An erased cell reads as a space, as in getViewport(). */
	getCell(x: number, y: number): VirtualTerminalCell {
		const buffer = this.xterm.buffer.active;
		const cell = buffer.getLine(buffer.viewportY + y)?.getCell(x);
		if (!cell) throw new RangeError(`No cell at column ${x}, row ${y}`);
		const chars = cell.getChars();
		return {
			chars: chars === "" && cell.getWidth() === 1 ? " " : chars,
			width: cell.getWidth(),
			fgMode: cell.getFgColorMode() >>> 24,
			fg: cell.getFgColor(),
			bgMode: cell.getBgColorMode() >>> 24,
			bg: cell.getBgColor(),
			bold: cell.isBold() !== 0,
			dim: cell.isDim() !== 0,
			italic: cell.isItalic() !== 0,
			underline: cell.isUnderline() !== 0,
			blink: cell.isBlink() !== 0,
			inverse: cell.isInverse() !== 0,
			invisible: cell.isInvisible() !== 0,
			strikethrough: cell.isStrikethrough() !== 0,
		};
	}

	/** Wait for TUI's throttled render pipeline to settle. */
	async waitForRender(): Promise<void> {
		await new Promise<void>((resolve) => process.nextTick(resolve));
		await new Promise<void>((resolve) => setTimeout(resolve, 20));
		await this.flush();
	}
}

function createVisibleWidthProvider(): IUnicodeVersionProvider {
	const segmenter = getGraphemeSegmenter();
	let cluster = "";
	let clusterWidth = 0;
	const properties = (width: number, joinsPreceding: boolean) =>
		(Math.min(width, 2) << 1) | (joinsPreceding ? 1 : 0);
	return {
		version: "pi-tui-visible-width",
		wcwidth: (codePoint) => Math.min(visibleWidth(String.fromCodePoint(codePoint)), 2) as 0 | 1 | 2,
		// xterm calls this once per code point and resets `preceding` to 0 after control and escape sequences.
		charProperties(codePoint, preceding) {
			const char = String.fromCodePoint(codePoint);
			const joined = cluster + char;
			if (preceding !== 0 && segmenter.segment(joined).containing(0)?.segment === joined) {
				cluster = joined;
				// xterm cannot narrow a cell group, and a cluster can measure narrower midway, as ZWJ sequences do.
				clusterWidth = Math.max(clusterWidth, visibleWidth(joined));
				return properties(clusterWidth, true);
			}
			cluster = char;
			clusterWidth = visibleWidth(char);
			return properties(clusterWidth, clusterWidth === 0);
		},
	};
}

function createTerminalAppProvider(): IUnicodeVersionProvider {
	const wcwidth = (codePoint: number): 0 | 1 | 2 => {
		if (codePoint === 0xfe0f) return 0;
		// The joiner of a ZWJ sequence, the box of a keycap and each half of a flag.
		if (codePoint === 0x200d || codePoint === 0x20e3 || (codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff)) return 1;
		return Math.min(visibleWidth(String.fromCodePoint(codePoint)), 2) as 0 | 1 | 2;
	};
	return {
		version: "terminal-app",
		wcwidth,
		charProperties(codePoint, preceding) {
			const width = wcwidth(codePoint);
			return width === 0 && preceding !== 0 ? preceding | 1 : width << 1;
		},
	};
}
