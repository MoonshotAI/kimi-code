import { OSC133_ZONE_PREFIX } from "./layout.ts";
import { isImageLine } from "./terminal-image.ts";
import { CURSOR_MARKER, withLineReset } from "./tui.ts";
import { sliceByColumn, visibleWidth } from "./utils.ts";

export const BEGIN_SYNCHRONIZED_OUTPUT = "\x1b[?2026h";
export const END_SYNCHRONIZED_OUTPUT = "\x1b[?2026l";
const ENTER_ALT_SCREEN = "\x1b[?1049h";
const EXIT_ALT_SCREEN = "\x1b[?1049l";
const DISABLE_AUTOWRAP = "\x1b[?7l";
const ENABLE_AUTOWRAP = "\x1b[?7h";
const ENABLE_BUTTON_MOTION_MOUSE = "\x1b[?1000h\x1b[?1002h\x1b[?1004h\x1b[?1006h";
const ENABLE_ALL_MOTION_MOUSE = "\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1004h\x1b[?1006h";
const DISABLE_MOUSE = "\x1b[?1006l\x1b[?1004l\x1b[?1003l\x1b[?1002l\x1b[?1000l";

function mouseTrackingSequence(): string {
	const term = process.env['TERM']?.toLowerCase() ?? "";
	// Multiplexers can lag when every pointer movement is forwarded. Button-motion
	// tracking preserves clicks, wheel events, selections, and scrollbar dragging.
	const multiplexed =
		process.env['TMUX'] !== undefined ||
		process.env['ZELLIJ'] !== undefined ||
		process.env['STY'] !== undefined ||
		term.startsWith("tmux") ||
		term.startsWith("screen");
	return multiplexed ? ENABLE_BUTTON_MOTION_MOUSE : ENABLE_ALL_MOTION_MOUSE;
}

function printedLine(line: string, width: number): string {
	const bare = line.replace(OSC133_ZONE_PREFIX, "").replaceAll(CURSOR_MARKER, "");
	if (isImageLine(bare)) return bare;
	const printed = withLineReset(bare);
	return visibleWidth(printed) <= width ? printed : sliceByColumn(printed, 0, width, true);
}

export class AltScreenModes {
	private readonly mouse: boolean;
	private readonly deferMouseTracking: boolean;
	private entered = false;

	constructor(mouse: boolean, deferMouseTracking = false) {
		this.mouse = mouse;
		this.deferMouseTracking = deferMouseTracking;
	}

	get active(): boolean {
		return this.entered;
	}

	get mouseTracking(): string {
		return this.mouse ? mouseTrackingSequence() : "";
	}

	enter(): string {
		this.entered = true;
		const mouseSequence = this.deferMouseTracking ? "" : this.mouseTracking;
		return `${ENTER_ALT_SCREEN}${DISABLE_AUTOWRAP}${mouseSequence}\x1b[2J\x1b[H\x1b[?25l`;
	}

	restore(cleanup: string): string | undefined {
		if (!this.entered) return undefined;
		return `${BEGIN_SYNCHRONIZED_OUTPUT}${cleanup}${this.mouse ? DISABLE_MOUSE : ""}${ENABLE_AUTOWRAP}${END_SYNCHRONIZED_OUTPUT}`;
	}

	leave(preserveScreen: boolean, columns: number, document: (width: number) => readonly string[]): string | undefined {
		if (!this.entered) return undefined;
		this.entered = false;
		if (preserveScreen) return `${BEGIN_SYNCHRONIZED_OUTPUT}${EXIT_ALT_SCREEN}\x1b[?25h${END_SYNCHRONIZED_OUTPUT}`;
		const width = Math.max(1, columns);
		const rows = document(width).map((line) => `\r\x1b[2K${printedLine(line, width)}`);
		return `${BEGIN_SYNCHRONIZED_OUTPUT}${EXIT_ALT_SCREEN}${DISABLE_AUTOWRAP}${rows.join("\r\n")}\x1b[0m${ENABLE_AUTOWRAP}\r\n\x1b[?25h${END_SYNCHRONIZED_OUTPUT}`;
	}

	exitRestorePrefix(base: string): string {
		if (!this.entered) return base;
		return `${END_SYNCHRONIZED_OUTPUT}${this.mouse ? DISABLE_MOUSE : ""}${ENABLE_AUTOWRAP}${base}`;
	}

	exitRestoreSuffix(base: string): string {
		// Kitty keyboard flags are per screen, so the terminal pops them before the alternate screen is left.
		return `${base}${this.entered ? `${EXIT_ALT_SCREEN}\x1b[?25h` : ""}`;
	}
}
